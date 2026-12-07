//! One signer across a fetch: every APK (loose, or inside an `.xapk`/`.apks`) whose APK Signing
//! Block (v2/v3) names a certificate must name the same one. A mirror that re-signed or modified
//! a split fails here and is not kept. Only the signing block is read (no signature is
//! verified): this catches mixed or swapped files, the rest is the store's own hashes.

use std::io::{Read as _, Seek as _, SeekFrom};
use std::path::{Path, PathBuf};

use sha2::Digest as _;

use super::FetchError;

const EOCD_SIG: u32 = 0x0605_4b50;
const BLOCK_MAGIC: &[u8; 16] = b"APK Sig Block 42";
const V2_ID: u32 = 0x7109_871a;
const V3_ID: u32 = 0xf053_68c0;
/// Most of a file's end searched for the zip's end record (its comment is at most 64 KB).
const EOCD_SEARCH: u64 = 64 * 1024 + 22;
/// Signing blocks are small; a bigger "block" is not one.
const MAX_BLOCK: u64 = 16 * 1024 * 1024;

/// Checks the fetched files. Bundles are opened and their APKs read one at a time into `scratch`.
pub fn same_signer(files: &[PathBuf], scratch: &Path) -> Result<(), FetchError> {
    let mut certs: Vec<(String, String)> = Vec::new();
    for file in files {
        let ext = file
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let name = file
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_owned();
        match ext.as_str() {
            "apk" => {
                if let Some(c) = cert_of(file) {
                    certs.push((name, c));
                }
            }
            "xapk" | "apks" => certs.extend(bundle_certs(file, scratch)),
            _ => {}
        }
    }
    let Some((first_name, first)) = certs.first() else {
        return Ok(());
    };
    if let Some((other, _)) = certs.iter().find(|(_, c)| c != first) {
        return Err(FetchError::Broken {
            why: format!("{first_name} and {other} are signed by different keys; not kept"),
        });
    }
    Ok(())
}

/// The certificates of the APKs inside a bundle.
fn bundle_certs(bundle: &Path, scratch: &Path) -> Vec<(String, String)> {
    let Ok(file) = std::fs::File::open(bundle) else {
        return Vec::new();
    };
    let Ok(mut zip) = zip::ZipArchive::new(file) else {
        return Vec::new();
    };
    let tmp = scratch.join(".sigcheck.apk");
    let mut out = Vec::new();
    for i in 0..zip.len() {
        let Ok(mut entry) = zip.by_index(i) else {
            continue;
        };
        let Ok(name) = entry.name().map(|n| n.to_string()) else {
            continue;
        };
        if !name.to_ascii_lowercase().ends_with(".apk") || entry.is_dir() {
            continue;
        }
        let copied =
            std::fs::File::create(&tmp).and_then(|mut w| std::io::copy(&mut entry, &mut w));
        if copied.is_ok()
            && let Some(c) = cert_of(&tmp)
        {
            out.push((name, c));
        }
    }
    let _ = std::fs::remove_file(&tmp);
    out
}

/// SHA-256 (hex) of the first signer's certificate in an APK's v3 or v2 signing block.
#[must_use]
pub fn cert_of(apk: &Path) -> Option<String> {
    let mut f = std::fs::File::open(apk).ok()?;
    let len = f.metadata().ok()?.len();
    let tail_len = len.min(EOCD_SEARCH);
    f.seek(SeekFrom::Start(len - tail_len)).ok()?;
    let mut tail = vec![0u8; usize::try_from(tail_len).ok()?];
    f.read_exact(&mut tail).ok()?;
    let eocd = (0..tail.len().saturating_sub(21))
        .rev()
        .find(|&i| u32_at(&tail, i) == Some(EOCD_SIG))?;
    let cd_offset = u64::from(u32_at(&tail, eocd + 16)?);
    if cd_offset < 24 {
        return None;
    }
    // The block ends right before the central directory: its size, then the magic.
    f.seek(SeekFrom::Start(cd_offset - 24)).ok()?;
    let mut foot = [0u8; 24];
    f.read_exact(&mut foot).ok()?;
    if &foot[8..] != BLOCK_MAGIC {
        return None;
    }
    let size = u64::from_le_bytes(foot[..8].try_into().ok()?);
    if !(24..=MAX_BLOCK).contains(&size) || size + 8 > cd_offset {
        return None;
    }
    let start = cd_offset - size - 8;
    f.seek(SeekFrom::Start(start + 8)).ok()?;
    let mut pairs = vec![0u8; usize::try_from(size - 24).ok()?];
    f.read_exact(&mut pairs).ok()?;
    let mut v2 = None;
    let mut v3 = None;
    let mut at = 0usize;
    while at + 12 <= pairs.len() {
        let pair_len =
            usize::try_from(u64::from_le_bytes(pairs[at..at + 8].try_into().ok()?)).ok()?;
        let end = at.checked_add(8)?.checked_add(pair_len)?;
        if pair_len < 4 || end > pairs.len() {
            break;
        }
        let id = u32_at(&pairs, at + 8)?;
        let value = &pairs[at + 12..end];
        match id {
            V2_ID => v2 = Some(value),
            V3_ID => v3 = Some(value),
            _ => {}
        }
        at = end;
    }
    let cert = v3
        .and_then(first_cert)
        .or_else(|| v2.and_then(first_cert))?;
    Some(
        sha2::Sha256::digest(cert)
            .iter()
            .fold(String::with_capacity(64), |mut s, b| {
                use std::fmt::Write as _;
                let _ = write!(s, "{b:02x}");
                s
            }),
    )
}

/// signers → first signer → signed data → certificates → first certificate (all
/// length-prefixed, little-endian u32).
fn first_cert(block: &[u8]) -> Option<&[u8]> {
    let signers = prefixed(block, 0)?;
    let signer = prefixed(signers, 0)?;
    let signed_data = prefixed(signer, 0)?;
    let digests_len = usize::try_from(u32_at(signed_data, 0)?).ok()?;
    let certs = prefixed(signed_data, 4 + digests_len)?;
    prefixed(certs, 0)
}

/// The length-prefixed slice at `at`.
fn prefixed(buf: &[u8], at: usize) -> Option<&[u8]> {
    let len = usize::try_from(u32_at(buf, at)?).ok()?;
    buf.get(at + 4..at.checked_add(4)?.checked_add(len)?)
}

fn u32_at(buf: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(buf.get(at..at + 4)?.try_into().ok()?))
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::io::Write as _;

    /// A minimal zip with a v2 signing block naming `cert`, as an APK has.
    #[allow(clippy::cast_possible_truncation)]
    pub fn signed_apk(path: &Path, cert: &[u8]) {
        // A zip with one stored entry, written by hand so the block can sit before the CD.
        let name = b"a.txt";
        let data = b"hi";
        let mut local = Vec::new();
        local.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        local.extend_from_slice(&[20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        local.extend_from_slice(&0u32.to_le_bytes()); // crc (unchecked here)
        local.extend_from_slice(&(data.len() as u32).to_le_bytes());
        local.extend_from_slice(&(data.len() as u32).to_le_bytes());
        local.extend_from_slice(&(name.len() as u16).to_le_bytes());
        local.extend_from_slice(&0u16.to_le_bytes());
        local.extend_from_slice(name);
        local.extend_from_slice(data);

        let lp = |b: &[u8]| {
            let mut v = (b.len() as u32).to_le_bytes().to_vec();
            v.extend_from_slice(b);
            v
        };
        let certs = lp(&lp(cert));
        let mut data = lp(&[]); // no digests
        data.extend_from_slice(&certs);
        let signer = lp(&lp(&data));
        let value = lp(&signer);
        let mut pair = ((value.len() + 4) as u64).to_le_bytes().to_vec();
        pair.extend_from_slice(&V2_ID.to_le_bytes());
        pair.extend_from_slice(&value);
        let size = (pair.len() + 24) as u64;
        let mut block = size.to_le_bytes().to_vec();
        block.extend_from_slice(&pair);
        block.extend_from_slice(&size.to_le_bytes());
        block.extend_from_slice(BLOCK_MAGIC);

        let cd_offset = (local.len() + block.len()) as u32;
        let mut cd = Vec::new();
        cd.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        cd.extend_from_slice(&[20, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        cd.extend_from_slice(&0u32.to_le_bytes());
        cd.extend_from_slice(&(data.len() as u32).to_le_bytes());
        cd.extend_from_slice(&(data.len() as u32).to_le_bytes());
        cd.extend_from_slice(&(name.len() as u16).to_le_bytes());
        cd.extend_from_slice(&[0; 12]);
        cd.extend_from_slice(&0u32.to_le_bytes()); // local header offset
        cd.extend_from_slice(name);
        let mut eocd = Vec::new();
        eocd.extend_from_slice(&EOCD_SIG.to_le_bytes());
        eocd.extend_from_slice(&[0, 0, 0, 0, 1, 0, 1, 0]);
        eocd.extend_from_slice(&(cd.len() as u32).to_le_bytes());
        eocd.extend_from_slice(&cd_offset.to_le_bytes());
        eocd.extend_from_slice(&0u16.to_le_bytes());

        let mut f = std::fs::File::create(path).unwrap();
        for part in [&local, &block, &cd, &eocd] {
            f.write_all(part).unwrap();
        }
    }

    #[test]
    #[allow(clippy::cast_possible_truncation)]
    fn one_signer_passes_and_a_swapped_split_fails() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().join("base.apk");
        let split = dir.path().join("split.apk");
        let other = dir.path().join("other.apk");
        signed_apk(&base, b"developer-cert");
        signed_apk(&split, b"developer-cert");
        signed_apk(&other, b"mirror-cert");
        assert_eq!(cert_of(&base), cert_of(&split));
        assert!(cert_of(&base).is_some());
        same_signer(&[base.clone(), split.clone()], dir.path()).unwrap();
        let err = same_signer(&[base.clone(), other.clone()], dir.path()).unwrap_err();
        assert!(matches!(err, FetchError::Broken { .. }), "{err:?}");

        // The same inside an XAPK.
        let xapk = dir.path().join("game.xapk");
        let mut z = zip::ZipWriter::new(std::fs::File::create(&xapk).unwrap());
        for (n, p) in [("base.apk", &base), ("config.apk", &other)] {
            z.start_file(n, zip::write::SimpleFileOptions::default())
                .unwrap();
            z.write_all(&std::fs::read(p).unwrap()).unwrap();
        }
        z.finish().unwrap();
        assert!(same_signer(&[xapk], dir.path()).is_err());

        // An unsigned file (no block) says nothing.
        let plain = dir.path().join("plain.apk");
        std::fs::write(&plain, b"PK\x03\x04 not really").unwrap();
        assert_eq!(cert_of(&plain), None);
        same_signer(&[base, plain], dir.path()).unwrap();
    }
}
