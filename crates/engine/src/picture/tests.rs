use std::collections::BTreeMap;

use mosim_project::Project;
use serde_json::json;

use super::*;

/// A `w` × `h` PNG.
fn png(w: u32, h: u32) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut enc = ::png::Encoder::new(&mut out, w, h);
        enc.set_color(::png::ColorType::Rgba);
        enc.set_depth(::png::BitDepth::Eight);
        let mut wr = enc.write_header().unwrap();
        wr.write_image_data(&vec![200u8; (w * h * 4) as usize])
            .unwrap();
    }
    out
}

fn project() -> (tempfile::TempDir, Project) {
    let dir = tempfile::tempdir().unwrap();
    let project =
        mosim_project::init::init(dir.path(), mosim_project::init::InitOptions::default()).unwrap();
    (dir, project)
}

/// A picture in Studio's imports.
fn studio_picture(project: &Project, name: &str, w: u32, h: u32) -> String {
    let path = crate::studio::import_path(project, name).unwrap();
    std::fs::write(&path, png(w, h)).unwrap();
    project.relative(&path).unwrap()
}

fn paint(id: &str, w: u32, h: u32) -> PicLayer {
    PicLayer {
        id: id.into(),
        name: "Paint".into(),
        source: LayerSource::Paint {
            tiles: BTreeMap::new(),
        },
        width: w,
        height: h,
        transform: LayerTransform {
            x: f64::from(w) / 2.0,
            y: f64::from(h) / 2.0,
            ..LayerTransform::default()
        },
        hidden: false,
        locked: false,
        opacity: 1.0,
        blend: Blend::Normal,
        mask: None,
        filters: Vec::new(),
        pin: None,
        variants: Vec::new(),
    }
}

#[test]
fn turning_flipping_cropping_and_resizing_move_the_layers() {
    let mut doc = PicDoc::of_picture("a.png", "a", 200, 100);
    apply(&mut doc, &PicOp::Turn { by: 90 }).unwrap();
    assert_eq!((doc.width, doc.height), (100, 200));
    let t = doc.layers[0].transform;
    assert_eq!((t.x, t.y, t.rotate), (50.0, 100.0, 90.0));
    apply(&mut doc, &PicOp::Turn { by: -90 }).unwrap();
    assert_eq!(doc.layers[0].transform.rotate, 0.0);
    assert_eq!(
        (doc.layers[0].transform.x, doc.layers[0].transform.y),
        (100.0, 50.0)
    );

    apply(&mut doc, &PicOp::Flip { axis: "x".into() }).unwrap();
    assert!(doc.layers[0].transform.flip_x);
    assert!(apply(&mut doc, &PicOp::Flip { axis: "z".into() }).is_err());

    apply(
        &mut doc,
        &PicOp::Canvas {
            width: 50,
            height: 50,
            dx: Some(-25.0),
            dy: Some(-10.0),
        },
    )
    .unwrap();
    assert_eq!(
        (doc.layers[0].transform.x, doc.layers[0].transform.y),
        (75.0, 40.0)
    );

    apply(
        &mut doc,
        &PicOp::Resize {
            width: 100,
            height: 100,
        },
    )
    .unwrap();
    let t = doc.layers[0].transform;
    assert_eq!((t.x, t.y, t.scale_x, t.scale_y), (150.0, 80.0, 2.0, 2.0));
    validate(&doc).unwrap();
}

#[test]
fn set_changes_one_value_and_is_checked() {
    let doc = PicDoc::of_picture("a.png", "a", 10, 10);
    let set = |path: &str, value: serde_json::Value| PicOp::Set {
        layer: "l1".into(),
        path: path.into(),
        value,
    };
    let out = apply_all(
        &doc,
        &[set("transform.x", json!(3.5)), set("opacity", json!(0.5))],
    )
    .unwrap();
    assert_eq!(out.layers[0].transform.x, 3.5);
    assert_eq!(out.layers[0].opacity, 0.5);
    assert!(apply_all(&doc, &[set("opacity", json!(2))]).is_err());
    assert!(apply_all(&doc, &[set("id", json!("x"))]).is_err());
    assert!(apply_all(&doc, &[set("transform.scaleX", json!(0))]).is_err());
    assert!(apply_all(&doc, &[set("blend", json!("nope"))]).is_err());
    let out = apply_all(&doc, &[set("mask", json!({ "tiles": {} }))]).unwrap();
    assert!(out.layers[0].mask.is_some());
    let f = json!([{ "id": "f1", "filter": "blur", "params": { "radius": 4 } }]);
    let out = apply_all(&doc, &[set("filters", f)]).unwrap();
    let out = apply_all(&out, &[set("filters.0.params.radius", json!(9))]).unwrap();
    assert_eq!(out.layers[0].filters[0].params["radius"], 9.0);

    // Tiles stay inside the layer.
    let mut doc = doc;
    doc.layers.push(paint("p", 300, 10));
    let tiles = |k: &str| PicOp::SetTiles {
        layer: "p".into(),
        mask: None,
        tiles: BTreeMap::from([(k.to_owned(), Some("0123456789abcdef0123".to_owned()))]),
    };
    assert!(apply_all(&doc, &[tiles("1,0")]).is_ok());
    assert!(apply_all(&doc, &[tiles("2,0")]).is_err());
    assert!(
        apply_all(
            &doc,
            &[tiles("0,0"), PicOp::RemoveLayer { layer: "p".into() }]
        )
        .is_ok()
    );
}

#[test]
fn a_studio_picture_is_edited_saved_and_kept() {
    let (_dir, project) = project();
    let img = studio_picture(&project, "hero.png", 300, 200);
    let s = open(&project, &img).unwrap();
    assert_eq!((s.doc.width, s.doc.height), (300, 200));
    assert_eq!(s.steps.len(), 0);
    let doc_path = project.root().join(img.replace(".png", ".pic.json"));
    assert!(!doc_path.exists(), "opening writes nothing");

    // A painted layer with a tile.
    let blobs = put_blobs(&project, &img, &[png(256, 256)]).unwrap();
    assert!(put_blobs(&project, &img, &[b"nope".to_vec()]).is_err());
    let ops = [
        PicOp::AddLayer {
            layer: paint("p1", 300, 200),
            index: None,
        },
        PicOp::SetTiles {
            layer: "p1".into(),
            mask: None,
            tiles: BTreeMap::from([("0,0".to_owned(), Some(blobs[0].clone()))]),
        },
    ];
    let s = apply_ops(&project, &img, &ops, None).unwrap();
    assert_eq!(s.steps, vec!["Add Paint".to_owned()]);
    assert!(s.doc.unsaved);
    assert!(doc_path.is_file());
    // A tile that isn't there is refused.
    let missing = PicOp::SetTiles {
        layer: "p1".into(),
        mask: None,
        tiles: BTreeMap::from([("1,0".to_owned(), Some("ffffffffffffffffffff".to_owned()))]),
    };
    assert!(apply_ops(&project, &img, &[missing], None).is_err());

    let s = undo(&project, &img, false, 1).unwrap();
    assert_eq!(s.doc.layers.len(), 1);
    assert_eq!(s.redo, vec!["Add Paint".to_owned()]);
    let s = undo(&project, &img, true, 1).unwrap();
    assert_eq!(s.doc.layers.len(), 2);

    // Save over: the original is kept with the document first.
    let s = save(&project, &img, &png(300, 200), None, "").unwrap();
    assert_eq!(s.image, img);
    assert!(!s.doc.unsaved);
    let LayerSource::Picture { src, .. } = &s.doc.layers[0].source else {
        panic!("a picture layer");
    };
    assert!(src.starts_with("blob:"));
    // Undo still starts from the kept original, not the saved picture.
    let back = undo(&project, &img, false, 1).unwrap();
    assert!(
        matches!(&back.doc.layers[0].source, LayerSource::Picture { src: s2, .. } if s2 == src)
    );
    assert!(back.doc.unsaved);

    // Save as: a new picture with its own document; the old one goes back to how it was saved.
    let again = apply_ops(
        &project,
        &img,
        &[PicOp::Flip { axis: "x".into() }],
        Some("Flip it"),
    )
    .unwrap();
    assert_eq!(again.steps.last().map(String::as_str), Some("Flip it"));
    let copy = save(&project, &img, &png(300, 200), Some("Hero 2"), "").unwrap();
    assert_ne!(copy.image, img);
    assert_eq!(copy.steps.len(), 0);
    assert!(copy.doc.layers[0].transform.flip_x);
    let old = open(&project, &img).unwrap();
    assert!(!old.doc.layers[0].transform.flip_x);

    // Exports land in Studio's exports.
    let out = export(&project, &img, &[("hero@2x.png".to_owned(), png(4, 4))]).unwrap();
    assert_eq!(out, vec![".mosim/studio/exports/hero@2x.png".to_owned()]);
    assert!(export(&project, &img, &[("../x.png".to_owned(), png(4, 4))]).is_err());
    assert!(export(&project, &img, &[("x.png".to_owned(), b"nope".to_vec())]).is_err());

    // Deleting the picture removes its document.
    forget(&project.root().join(&img));
    assert!(!doc_path.exists());
}

#[test]
fn an_art_picture_is_opened_saved_and_versioned() {
    let (_dir, project) = project();
    let req = crate::art::create(
        &project,
        &crate::art::NewArtRequest {
            title: "Gem".into(),
            prompt: "A gem.".into(),
            ..crate::art::NewArtRequest::default()
        },
    )
    .unwrap();
    let base = project.meta_dir().join("art/gem/results");
    std::fs::create_dir_all(base.join("v1")).unwrap();
    std::fs::create_dir_all(base.join("v2")).unwrap();
    std::fs::write(base.join("v1/gem.png"), png(64, 32)).unwrap();
    std::fs::write(base.join("v2/gem.png"), png(32, 64)).unwrap();
    let img = ".mosim/art/gem/results/v2/gem.png";
    let s = open(&project, img).unwrap();
    assert_eq!((s.doc.width, s.doc.height), (32, 64));
    assert!(s.blocked.is_none());
    let _ = req;

    let s = save(&project, img, &png(32, 64), None, "").unwrap();
    assert!(base.join("v2/gem.pic.json").is_file());
    assert!(
        matches!(&s.doc.layers[0].source, LayerSource::Picture { src, .. } if src.starts_with("blob:"))
    );

    let s = save(&project, img, &png(32, 64), Some("gem-b"), "brighter").unwrap();
    assert_eq!(s.image, ".mosim/art/gem/results/v3/gem-b.png");
    assert!(base.join("v3/gem-b.pic.json").is_file());
    assert!(
        crate::art::get(&project, "gem")
            .unwrap()
            .prompt
            .contains("brighter")
    );
    // A picture outside art and Studio isn't a picture to edit here.
    assert!(open(&project, "public/x.png").is_err());
}

#[test]
fn a_piece_picture_is_saved_as_the_piece_s_next_picture() {
    let (_dir, project) = project();
    let char_dir = project.meta_dir().join("characters/hero");
    std::fs::create_dir_all(char_dir.join("scene/pieces")).unwrap();
    std::fs::write(char_dir.join("body.json"), "{}").unwrap();
    std::fs::write(char_dir.join("scene/pieces/arm.png"), png(40, 20)).unwrap();
    let img = ".mosim/characters/hero/scene/pieces/arm.png";
    let s = open(&project, img).unwrap();
    assert_eq!((s.doc.width, s.doc.height), (40, 20));
    assert!(s.blocked.is_none());

    apply_ops(
        &project,
        img,
        &[PicOp::Canvas {
            width: 30,
            height: 20,
            dx: Some(-5.0),
            dy: None,
        }],
        Some("Crop"),
    )
    .unwrap();
    // Pieces are never saved over: their next picture keeps the document.
    assert!(save(&project, img, &png(30, 20), None, "").is_err());
    let made = save(&project, img, &png(30, 20), Some("arm"), "").unwrap();
    assert_eq!(made.image, ".mosim/characters/hero/scene/pieces/arm-e1.png");
    assert_eq!(made.doc.width, 30);
    assert!(char_dir.join("scene/pieces/arm-e1.pic.json").is_file());
    // The old picture is as it was.
    assert_eq!(open(&project, img).unwrap().doc.width, 40);

    // Not a rigged character, or not a PNG: refused.
    assert!(open(&project, ".mosim/characters/nobody/x.png").is_err());
}

#[test]
fn a_game_picture_is_only_shown() {
    let (_dir, project) = project();
    std::fs::create_dir_all(project.root().join("assets/ui")).unwrap();
    std::fs::write(project.root().join("assets/ui/panel.png"), png(48, 48)).unwrap();
    let img = "assets/ui/panel.png";
    let s = open(&project, img).unwrap();
    assert_eq!((s.doc.width, s.doc.height), (48, 48));
    assert!(s.blocked.is_some());
    assert!(apply_ops(&project, img, &[PicOp::Turn { by: 90 }], None).is_err());
    assert!(put_blobs(&project, img, &[png(4, 4)]).is_err());
    assert!(save(&project, img, &png(48, 48), Some("x"), "").is_err());
    assert!(!project.root().join("assets/ui/panel.pic.json").exists());
    assert!(open(&project, "../outside.png").is_err());
}

fn text_layer(id: &str) -> PicLayer {
    let mut l = paint(id, 400, 100);
    l.name = "Headline".into();
    l.source = serde_json::from_value(json!({
        "kind": "text", "text": "Hop sky-high!", "font": "Inter Variable", "size": 48,
        "color": "#ffffff"
    }))
    .unwrap();
    l
}

#[test]
fn text_shape_and_game_layers_are_checked() {
    let mut doc = PicDoc::of_picture("a.png", "a", 800, 600);
    let t = text_layer("t1");
    apply(
        &mut doc,
        &PicOp::AddLayer {
            layer: t,
            index: None,
        },
    )
    .unwrap();
    validate(&doc).unwrap();
    let LayerSource::Text {
        weight,
        align,
        fit,
        line_height,
        ..
    } = &doc.layers[1].source
    else {
        panic!("a text layer");
    };
    assert_eq!((*weight, *align, *fit), (400, TextAlign::Center, true));
    assert!((line_height - 1.2).abs() < 1e-9);

    let bad_color = PicOp::Set {
        layer: "t1".into(),
        path: "source.color".into(),
        value: json!("white"),
    };
    assert!(apply_all(&doc, &[bad_color]).is_err());
    let bad_lang = PicOp::Set {
        layer: "t1".into(),
        path: "source.texts".into(),
        value: json!({ "Spanish": "¡Salta!" }),
    };
    assert!(apply_all(&doc, &[bad_lang]).is_err());
    let es = PicOp::Set {
        layer: "t1".into(),
        path: "source.texts".into(),
        value: json!({ "es": "¡Salta!" }),
    };
    apply_all(&doc, &[es]).unwrap();

    let mut shape = paint("s1", 100, 100);
    shape.source = serde_json::from_value(
        json!({ "kind": "shape", "shape": "star", "fill": "#ffcc00", "sides": 2 }),
    )
    .unwrap();
    assert!(
        apply_all(
            &doc,
            &[PicOp::AddLayer {
                layer: shape.clone(),
                index: None
            }]
        )
        .is_err()
    );
    if let LayerSource::Shape { sides, .. } = &mut shape.source {
        *sides = 5;
    }
    apply_all(
        &doc,
        &[PicOp::AddLayer {
            layer: shape,
            index: None,
        }],
    )
    .unwrap();

    let mut game = paint("g1", 100, 100);
    game.source = LayerSource::Game {
        shot: "actor~hero@cut.iphone-15".into(),
    };
    apply_all(
        &doc,
        &[PicOp::AddLayer {
            layer: game.clone(),
            index: None,
        }],
    )
    .unwrap();
    game.source = LayerSource::Game {
        shot: "../secret@x.png".into(),
    };
    assert!(
        apply_all(
            &doc,
            &[PicOp::AddLayer {
                layer: game,
                index: None
            }]
        )
        .is_err()
    );
}

#[test]
fn sizes_keep_their_own_changes_and_lose_them_with_the_layer() {
    let mut doc = PicDoc::of_picture("a.png", "a", 1080, 1080);
    apply(
        &mut doc,
        &PicOp::AddLayer {
            layer: text_layer("t1"),
            index: None,
        },
    )
    .unwrap();
    let story = Artboard {
        id: "story".into(),
        name: "Story".into(),
        width: 1080,
        height: 1920,
        patches: BTreeMap::new(),
    };
    let doc = apply_all(
        &doc,
        &[PicOp::AddBoard {
            board: story.clone(),
            index: None,
        }],
    )
    .unwrap();
    assert!(
        apply_all(
            &doc,
            &[PicOp::AddBoard {
                board: story,
                index: None
            }]
        )
        .is_err()
    );

    let here = PicOp::SetBoard {
        board: "story".into(),
        path: "patches.t1".into(),
        value: json!({ "transform": { "y": 300.0 } }),
    };
    let doc = apply_all(&doc, &[here]).unwrap();
    assert_eq!(doc.boards[0].patches["t1"]["transform"]["y"], json!(300.0));
    assert_eq!(
        describe(
            &doc,
            &[PicOp::SetBoard {
                board: "story".into(),
                path: "patches.t1".into(),
                value: Value::Null,
            }]
        ),
        "Change on Story only"
    );

    // A patch for a layer that isn't there, or one that breaks the layer, is refused.
    let ghost = PicOp::SetBoard {
        board: "story".into(),
        path: "patches.nope".into(),
        value: json!({ "hidden": true }),
    };
    assert!(apply_all(&doc, &[ghost]).is_err());
    let broken = PicOp::SetBoard {
        board: "story".into(),
        path: "patches.t1".into(),
        value: json!({ "opacity": 4 }),
    };
    assert!(apply_all(&doc, &[broken]).is_err());

    // Back to the size's own layout.
    let auto = PicOp::SetBoard {
        board: "story".into(),
        path: "patches.t1".into(),
        value: Value::Null,
    };
    assert_eq!(apply_all(&doc, &[auto]).unwrap().boards[0].patches.len(), 0);

    let gone = apply_all(&doc, &[PicOp::RemoveLayer { layer: "t1".into() }]).unwrap();
    assert_eq!(gone.boards[0].patches.len(), 0);
    let none = apply_all(
        &gone,
        &[PicOp::RemoveBoard {
            board: "story".into(),
        }],
    )
    .unwrap();
    assert_eq!(none.boards.len(), 0);
}

#[test]
fn versions_and_languages_are_checked() {
    let mut doc = PicDoc::of_picture("a.png", "a", 1080, 1080);
    apply(
        &mut doc,
        &PicOp::AddLayer {
            layer: text_layer("t1"),
            index: None,
        },
    )
    .unwrap();
    let two = PicOp::Set {
        layer: "t1".into(),
        path: "variants".into(),
        value: json!([{ "id": "v2", "name": "Reach the clouds",
            "patch": { "source": { "text": "Reach the clouds" } } }]),
    };
    let doc = apply_all(&doc, &[two]).unwrap();
    assert_eq!(doc.layers[1].variants.len(), 1);
    let mut v = serde_json::to_value(&doc.layers[1]).unwrap();
    merge_patch(&mut v, &doc.layers[1].variants[0].patch);
    assert_eq!(v["source"]["text"], json!("Reach the clouds"));
    assert_eq!(v["source"]["font"], json!("Inter Variable"));

    let breaks = PicOp::Set {
        layer: "t1".into(),
        path: "variants".into(),
        value: json!([{ "id": "v2", "name": "x", "patch": { "source": { "size": -3 } } }]),
    };
    assert!(apply_all(&doc, &[breaks]).is_err());
    let renames = PicOp::Set {
        layer: "t1".into(),
        path: "variants".into(),
        value: json!([{ "id": "v2", "name": "x", "patch": { "id": "other" } }]),
    };
    assert!(apply_all(&doc, &[renames]).is_err());

    let langs = |l: &[&str]| PicOp::Settings {
        background: None,
        smooth: None,
        format: None,
        langs: Some(l.iter().map(|s| (*s).to_owned()).collect()),
    };
    assert_eq!(
        apply_all(&doc, &[langs(&["en", "es", "pt-BR"])])
            .unwrap()
            .langs
            .len(),
        3
    );
    assert!(apply_all(&doc, &[langs(&["en", "en"])]).is_err());
    assert!(apply_all(&doc, &[langs(&["English"])]).is_err());
}

#[test]
fn a_new_design_has_every_size_of_its_format_and_saves_like_a_studio_picture() {
    let (_dir, project) = project();
    let s = create(&project, Some("image-ad"), None, Some("Launch banners")).unwrap();
    assert!(
        s.image.starts_with(".mosim/studio/launch-banners/"),
        "{}",
        s.image
    );
    let f = crate::studio::formats::picture("image-ad").unwrap();
    assert_eq!(
        (s.doc.width, s.doc.height),
        (f.sizes[0].width, f.sizes[0].height)
    );
    assert_eq!(s.doc.boards.len(), f.sizes.len() - 1);
    assert_eq!(s.doc.format.as_deref(), Some("image-ad"));
    assert!(s.doc.unsaved);
    assert!(
        s.doc
            .layers
            .iter()
            .any(|l| matches!(l.source, LayerSource::Text { .. }))
    );
    let list = crate::studio::list(&project);
    let item = list.iter().find(|p| p.id == "launch-banners").unwrap();
    assert_eq!(item.kind, "design");
    assert_eq!(item.media.len(), 1);

    // A second one with the same name gets its own folder.
    let again = create(
        &project,
        Some("image-ad"),
        Some("blank"),
        Some("Launch banners"),
    )
    .unwrap();
    assert!(again.image.starts_with(".mosim/studio/launch-banners-2/"));
    assert!(create(&project, Some("nope"), None, None).is_err());
    assert!(create(&project, Some("icon"), Some("nope"), None).is_err());

    let saved = save(&project, &s.image, &png(1080, 1080), None, "").unwrap();
    assert!(!saved.doc.unsaved);
    assert_eq!(saved.doc.boards.len(), f.sizes.len() - 1);

    // No format: an empty picture, one size, nothing on it.
    let empty = create(&project, None, None, None).unwrap();
    assert!(
        empty.image.starts_with(".mosim/studio/picture/"),
        "{}",
        empty.image
    );
    assert_eq!((empty.doc.width, empty.doc.height), (1920, 1080));
    assert!(empty.doc.layers.is_empty() && empty.doc.boards.is_empty());
    assert_eq!(empty.doc.format, None);
}

#[test]
fn pictures_a_version_swaps_in_are_kept_with_the_document() {
    let (_dir, project) = project();
    let image = studio_picture(&project, "base.png", 40, 30);
    let other = studio_picture(&project, "night.png", 40, 30);
    let s = open(&project, &image).unwrap();
    let night = PicOp::Set {
        layer: "l1".into(),
        path: "variants".into(),
        value: json!([{ "id": "v2", "name": "Night", "patch": { "source": { "src": other } } }]),
    };
    apply_ops(&project, &image, &[night], None).unwrap();
    let saved = save(&project, &s.image, &png(40, 30), None, "").unwrap();
    let src = saved.doc.layers[0].variants[0].patch["source"]["src"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(src.starts_with("blob:"), "{src}");
    assert!(saved.doc.blobs().contains(&&src[5..]));
}

// ---- AI tools (Phase 4) ---------------------------------------------------------------------------

/// A `w` × `h` PNG whose left half is clear (the "subject" is the right half).
fn half_clear(w: u32, h: u32) -> Vec<u8> {
    let mut b = crate::rig::png::Bitmap::blank(w, h);
    for y in 0..h {
        for x in w / 2..w {
            let i = ((y * w + x) * 4) as usize;
            b.data[i..i + 4].copy_from_slice(&[10, 20, 30, 255]);
        }
    }
    crate::rig::png::encode(&b).unwrap()
}

fn ask(tool: ai::AiTool) -> ai::AiAsk {
    ai::AiAsk {
        tool: Some(tool),
        ..ai::AiAsk::default()
    }
}

#[test]
fn an_ai_layer_tool_hides_the_layer_and_adds_what_came_back_over_it() {
    let (_d, project) = project();
    let image = studio_picture(&project, "hero.png", 100, 50);
    // Words alone don't make a layer tool: it needs a layer.
    assert!(ai::start(&project, &image, &ask(ai::AiTool::RemoveBackground)).is_err());
    let (job, files) = ai::start(
        &project,
        &image,
        &ai::AiAsk {
            layer: Some("l1".into()),
            by: "openai-image".into(),
            ..ask(ai::AiTool::RemoveBackground)
        },
    )
    .unwrap();
    assert_eq!(job.status, ai::AiJobStatus::Running);
    assert!(files.input.as_ref().unwrap().is_file());
    assert!(files.mask.is_none());
    // The editor sees the job running.
    let st = open(&project, &image).unwrap();
    assert_eq!(st.jobs.len(), 1);
    assert!(revs(&project).contains_key(&image));

    // It came back at twice the size: the new layer fills the same box.
    let st = ai::finish(
        &project,
        &image,
        &job.id,
        &[png(200, 100)],
        Some(0.04),
        true,
    )
    .unwrap();
    let layers = &st.doc.layers;
    assert_eq!(layers.len(), 2);
    assert!(layers[0].hidden, "the original is hidden, never changed");
    let new = &layers[1];
    assert_eq!((new.width, new.height), (200, 100));
    assert!((new.transform.scale_x - 0.5).abs() < 1e-9);
    assert_eq!((new.transform.x, new.transform.y), (50.0, 25.0));
    let LayerSource::Picture {
        src,
        ai: Some(made),
        ..
    } = &new.source
    else {
        panic!("not an AI picture layer: {:?}", new.source)
    };
    assert!(src.starts_with("blob:"));
    assert_eq!(made.tool, ai::AiTool::RemoveBackground);
    assert_eq!(made.usd, Some(0.04));
    assert_eq!(
        st.steps.last().map(String::as_str),
        Some("AI: Remove background")
    );
    let done = ai::job(&project, &image, &job.id).unwrap();
    assert_eq!(done.status, ai::AiJobStatus::Done);
    assert_eq!(done.made, vec![new.id.clone()]);
    // Once over, it can't land twice.
    assert!(ai::finish(&project, &image, &job.id, &[png(2, 2)], None, false).is_err());
    // One undo takes it all back.
    let st = undo(&project, &image, false, 1).unwrap();
    assert_eq!(st.doc.layers.len(), 1);
    assert!(!st.doc.layers[0].hidden);
}

#[test]
fn the_subject_becomes_the_layer_s_mask() {
    let (_d, project) = project();
    let image = studio_picture(&project, "hero.png", 300, 20);
    let (job, _) = ai::start(
        &project,
        &image,
        &ai::AiAsk {
            layer: Some("l1".into()),
            ..ask(ai::AiTool::Subject)
        },
    )
    .unwrap();
    assert_eq!(job.by, ai::ART_AGENT);
    // The art agent saves into the job's folder; Mosim picks it up.
    let dir = ai::dir_of(&project, &image, &job.id).unwrap();
    std::fs::write(dir.join("out.png"), half_clear(300, 20)).unwrap();
    let st = ai::finish_from_files(&project, &image, &job.id, None).unwrap();
    assert_eq!(st.doc.layers.len(), 1, "no new layer");
    let mask = st.doc.layers[0].mask.as_ref().expect("a mask");
    // Two tiles across (300 px): the left one is half clear, so it's kept; the right one is
    // fully shown, so it is left out.
    assert!(mask.tiles.contains_key("0,0"));
    assert!(!mask.tiles.contains_key("1,0"));
    let job = ai::job(&project, &image, &job.id).unwrap();
    assert_eq!(job.usd, None, "the art agent's cost isn't measured");
}

#[test]
fn fill_extend_and_make_work_on_the_canvas() {
    let (_d, project) = project();
    let image = studio_picture(&project, "bg.png", 40, 20);
    // Fill needs something to fill.
    assert!(ai::start(&project, &image, &ask(ai::AiTool::Fill)).is_err());
    let (fill, files) = ai::start(
        &project,
        &image,
        &ai::AiAsk {
            area: Some([0, 0, 10, 10]),
            prompt: "a cloud".into(),
            ..ask(ai::AiTool::Fill)
        },
    )
    .unwrap();
    assert!(files.mask.unwrap().is_file());
    let st = ai::finish(&project, &image, &fill.id, &[png(80, 40)], None, false).unwrap();
    let l = st.doc.layers.last().unwrap();
    assert!(l.mask.is_some(), "a fill shows only where it was asked");
    assert!((l.transform.scale_x - 0.5).abs() < 1e-9);

    let (ext, files) = ai::start(
        &project,
        &image,
        &ai::AiAsk {
            pad: Some([10, 0, 10, 0]),
            ..ask(ai::AiTool::Extend)
        },
    )
    .unwrap();
    let input = crate::rig::png::read(&files.input.unwrap()).unwrap();
    assert_eq!((input.width, input.height), (60, 20));
    let st = ai::finish(&project, &image, &ext.id, &[png(60, 20)], None, false).unwrap();
    assert_eq!((st.doc.width, st.doc.height), (60, 20));
    assert_eq!(st.doc.layers[0].name, "Extend canvas", "under everything");
    assert_eq!(st.doc.layers[1].transform.x, 30.0, "the rest moved over");

    assert!(
        ai::start(&project, &image, &ask(ai::AiTool::Make)).is_err(),
        "needs words"
    );
    let (make, files) = ai::start(
        &project,
        &image,
        &ai::AiAsk {
            prompt: "a gem".into(),
            count: Some(2),
            ..ask(ai::AiTool::Make)
        },
    )
    .unwrap();
    assert!(files.input.is_none());
    let st = ai::finish(
        &project,
        &image,
        &make.id,
        &[png(30, 30), png(30, 30)],
        None,
        false,
    )
    .unwrap();
    let n = st.doc.layers.len();
    assert!(!st.doc.layers[n - 2].hidden && st.doc.layers[n - 1].hidden);
    // Fit inside the 60×20 canvas.
    assert!((st.doc.layers[n - 1].transform.scale_x - 20.0 / 30.0).abs() < 1e-9);

    // Made again from the same input.
    let (again, files) = ai::again(&project, &image, &fill.id).unwrap();
    assert_ne!(again.id, fill.id);
    assert_eq!(again.tool, ai::AiTool::Fill);
    assert!(files.input.is_some() && files.mask.is_some());
}

#[test]
fn a_job_that_saves_nothing_fails() {
    let (_d, project) = project();
    let image = studio_picture(&project, "bg.png", 40, 20);
    let (job, files) = ai::start(
        &project,
        &image,
        &ai::AiAsk {
            prompt: "night".into(),
            ..ask(ai::AiTool::Restyle)
        },
    )
    .unwrap();
    let (task, attachments) = ai::agent_task(&project, &image, &job, &files);
    assert!(task.contains("out.png"));
    assert_eq!(attachments.len(), 1);
    ai::finish_from_files(&project, &image, &job.id, None).unwrap();
    let job = ai::job(&project, &image, &job.id).unwrap();
    assert_eq!(job.status, ai::AiJobStatus::Failed);
    assert!(job.error.unwrap().contains("nothing"));
}

#[test]
fn a_design_work_holds_more_pictures_each_its_own() {
    let (_dir, project) = project();
    let first = create(
        &project,
        Some("store-screenshots"),
        None,
        Some("Store shots"),
    )
    .unwrap();
    let blobs = put_blobs(&project, &first.image, &[png(256, 256)]).unwrap();

    // A fresh one from the format, in the same work.
    let fresh = add(
        &project,
        "store-shots",
        &NewPage::Fresh {
            format: Some("store-screenshots"),
            template: None,
        },
        None,
    )
    .unwrap();
    assert_eq!(fresh.image, ".mosim/studio/store-shots/store-shots-2.png");
    assert_eq!(fresh.doc.boards.len(), first.doc.boards.len());

    // A copy keeps the layers and pixels, not the history.
    let copy = add(
        &project,
        "store-shots",
        &NewPage::Copy {
            image: &first.image,
        },
        Some("Boss fight"),
    )
    .unwrap();
    assert_eq!(copy.image, ".mosim/studio/store-shots/boss-fight.png");
    assert_eq!(copy.doc.layers, first.doc.layers);
    assert_eq!(copy.steps, Vec::<String>::new());
    let dir = project
        .resolve(".mosim/studio/store-shots/boss-fight.pic")
        .unwrap();
    assert!(dir.join(format!("{}.blob", blobs[0])).is_file());

    let list = crate::studio::list(&project);
    let work = list.iter().find(|p| p.id == "store-shots").unwrap();
    assert_eq!(work.media.len(), 3);

    // Only into a design's work.
    assert!(
        add(
            &project,
            "exports",
            &NewPage::Fresh {
                format: None,
                template: None
            },
            None
        )
        .is_err()
    );
    assert!(
        add(
            &project,
            "nope",
            &NewPage::Fresh {
                format: None,
                template: None
            },
            None
        )
        .is_err()
    );
    assert!(
        add(
            &project,
            "store-shots",
            &NewPage::Copy { image: "nope.png" },
            None
        )
        .is_err()
    );
}

#[test]
fn deleting_a_design_work_takes_its_pictures_and_exports() {
    let (_dir, project) = project();
    let a = create(&project, Some("store-screenshots"), None, Some("Shots")).unwrap();
    let a2 = add(
        &project,
        "shots",
        &NewPage::Copy { image: &a.image },
        Some("Boss"),
    )
    .unwrap();
    let b = create(&project, Some("store-screenshots"), None, Some("Shots")).unwrap();
    assert!(b.image.starts_with(".mosim/studio/shots-2/"));
    // Both works have a picture named `shots`: their exports are told apart by the record.
    export(
        &project,
        &a.image,
        &[("shots-iphone.png".into(), png(4, 4))],
    )
    .unwrap();
    export(
        &project,
        &a2.image,
        &[("boss-iphone.png".into(), png(4, 4))],
    )
    .unwrap();
    export(&project, &b.image, &[("shots-ipad.png".into(), png(4, 4))]).unwrap();
    // An export from before the record, by a name only this work has.
    let exports = project.resolve(".mosim/studio/exports").unwrap();
    std::fs::write(exports.join("boss@2x.png"), png(4, 4)).unwrap();
    std::fs::write(exports.join("bossy.png"), png(4, 4)).unwrap();

    delete_work(&project, "shots").unwrap();
    assert!(!project.resolve(".mosim/studio/shots").unwrap().exists());
    assert!(!exports.join("shots-iphone.png").exists());
    assert!(!exports.join("boss-iphone.png").exists());
    assert!(!exports.join("boss@2x.png").exists());
    assert!(exports.join("bossy.png").exists());
    assert!(exports.join("shots-ipad.png").exists());
    assert!(project.resolve(&b.image).unwrap().exists());

    assert!(delete_work(&project, "shots").is_err());
    assert!(delete_work(&project, "exports").is_err());
}

#[test]
fn an_art_picture_in_a_sub_folder_request_opens() {
    let (_dir, project) = project();
    crate::art::create(
        &project,
        &crate::art::NewArtRequest {
            title: "Shot".into(),
            prompt: "A store shot.".into(),
            ..crate::art::NewArtRequest::default()
        },
    )
    .unwrap();
    let art = project.meta_dir().join("art");
    std::fs::create_dir_all(art.join("studio")).unwrap();
    std::fs::rename(art.join("shot"), art.join("studio/shot")).unwrap();
    let base = art.join("studio/shot/results/v1");
    std::fs::create_dir_all(&base).unwrap();
    std::fs::write(base.join("shot.png"), png(16, 16)).unwrap();
    let s = open(&project, ".mosim/art/studio/shot/results/v1/shot.png").unwrap();
    assert_eq!((s.doc.width, s.doc.height), (16, 16));
}
