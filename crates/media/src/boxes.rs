//! ISO-BMFF (MP4) box building and walking.

/// `size + kind + body`.
#[must_use]
pub fn plain(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + body.len());
    out.extend_from_slice(&u32::try_from(8 + body.len()).unwrap_or(0).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(body);
    out
}

/// A full box: `version + flags` before the body.
#[must_use]
pub fn full(kind: &[u8; 4], version: u8, flags: u32, body: &[u8]) -> Vec<u8> {
    let mut b = Vec::with_capacity(4 + body.len());
    b.push(version);
    b.extend_from_slice(&flags.to_be_bytes()[1..]);
    b.extend_from_slice(body);
    plain(kind, &b)
}

/// A box made of other boxes.
#[must_use]
pub fn group(kind: &[u8; 4], children: &[Vec<u8>]) -> Vec<u8> {
    plain(kind, &children.concat())
}

/// Big-endian writer for box bodies.
#[derive(Default)]
pub struct Body(pub Vec<u8>);

impl Body {
    pub fn u8(&mut self, v: u8) -> &mut Self {
        self.0.push(v);
        self
    }
    pub fn u16(&mut self, v: u16) -> &mut Self {
        self.0.extend_from_slice(&v.to_be_bytes());
        self
    }
    pub fn u32(&mut self, v: u32) -> &mut Self {
        self.0.extend_from_slice(&v.to_be_bytes());
        self
    }
    pub fn u64(&mut self, v: u64) -> &mut Self {
        self.0.extend_from_slice(&v.to_be_bytes());
        self
    }
    pub fn bytes(&mut self, v: &[u8]) -> &mut Self {
        self.0.extend_from_slice(v);
        self
    }
    pub fn zeros(&mut self, n: usize) -> &mut Self {
        self.0.resize(self.0.len() + n, 0);
        self
    }
    /// The unity transform every track uses.
    pub fn matrix(&mut self) -> &mut Self {
        for v in [0x0001_0000, 0, 0, 0, 0x0001_0000, 0, 0, 0, 0x4000_0000u32] {
            self.u32(v);
        }
        self
    }
}

/// A box found while walking: its kind and where its body is in the buffer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Found {
    pub kind: [u8; 4],
    /// Offset of the box's first byte.
    pub start: usize,
    /// Body range (after the header).
    pub body: (usize, usize),
}

/// The boxes directly inside `buf[from..to]`. Stops at the first broken box.
#[must_use]
pub fn children(buf: &[u8], from: usize, to: usize) -> Vec<Found> {
    let mut out = Vec::new();
    let mut at = from;
    let to = to.min(buf.len());
    while at + 8 <= to {
        let size32 = u32::from_be_bytes([buf[at], buf[at + 1], buf[at + 2], buf[at + 3]]);
        let kind = [buf[at + 4], buf[at + 5], buf[at + 6], buf[at + 7]];
        let (header, size) = match size32 {
            0 => (8, to - at),
            1 if at + 16 <= to => {
                let mut s = [0u8; 8];
                s.copy_from_slice(&buf[at + 8..at + 16]);
                (
                    16,
                    usize::try_from(u64::from_be_bytes(s)).unwrap_or(usize::MAX),
                )
            }
            1 => break,
            n => (8, n as usize),
        };
        if size < header || at.saturating_add(size) > to {
            break;
        }
        out.push(Found {
            kind,
            start: at,
            body: (at + header, at + size),
        });
        at += size;
    }
    out
}

/// The first child of `kind` inside `parent`'s body.
#[must_use]
pub fn find(buf: &[u8], parent: (usize, usize), kind: &[u8; 4]) -> Option<Found> {
    children(buf, parent.0, parent.1)
        .into_iter()
        .find(|f| &f.kind == kind)
}

/// Big-endian `u32` at `at`, 0 past the end.
#[must_use]
pub fn be32(buf: &[u8], at: usize) -> u32 {
    buf.get(at..at + 4)
        .map_or(0, |b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
}

/// Big-endian `u16` at `at`, 0 past the end.
#[must_use]
pub fn be16(buf: &[u8], at: usize) -> u16 {
    buf.get(at..at + 2)
        .map_or(0, |b| u16::from_be_bytes([b[0], b[1]]))
}

/// Big-endian `u64` at `at`, 0 past the end.
#[must_use]
pub fn be64(buf: &[u8], at: usize) -> u64 {
    buf.get(at..at + 8).map_or(0, |b| {
        let mut a = [0u8; 8];
        a.copy_from_slice(b);
        u64::from_be_bytes(a)
    })
}
