use super::*;

fn note(id: &str, text: &str) -> Item {
    Item {
        id: id.into(),
        kind: ItemType::Note,
        title: None,
        text: Some(text.into()),
        src: None,
        by: Some("user".into()),
        about: None,
        answers: Vec::new(),
        answer: None,
        picked: BTreeMap::new(),
        from: None,
        to: None,
        relation: None,
        label: None,
        color: None,
        size: None,
        scale: None,
        ..Item::default()
    }
}

#[test]
fn bad_ids_and_files_are_refused() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("plan");
    assert!(write_item(&dir, &note("../x", "no")).is_err());
    assert!(save_media(&dir, "a", "exe", b"x").is_err());
    assert!(save_media(&dir, "a", "svg", b"<svg><script/></svg>").is_err());
    let mut outside = note("o", "x");
    outside.src = Some("../../secret".into());
    assert!(write_item(&dir, &outside).is_err());
}

#[test]
fn copy_brings_files_links_and_places_under_free_ids() {
    let tmp = tempfile::tempdir().unwrap();
    let (from, to) = (tmp.path().join("a"), tmp.path().join("b"));
    write_item(&from, &note("boss", "A huge slime")).unwrap();
    move_item(&from, "boss", Some([5.0, 6.0])).unwrap();
    let src = save_media(&from, "grab-1", "png", b"png").unwrap();
    let mut pic = note("grab-1", "");
    pic.kind = ItemType::Image;
    pic.src = Some(src);
    write_item(&from, &pic).unwrap();
    let mut arrow = note("arrow-1", "");
    arrow.kind = ItemType::Arrow;
    arrow.from = Some("boss".into());
    arrow.to = Some("grab-1".into());
    write_item(&from, &arrow).unwrap();
    // `boss` is taken on the board it goes to.
    write_item(&to, &note("boss", "Mine")).unwrap();

    let all = ["boss", "grab-1", "arrow-1"].map(String::from);
    let copied = copy_items(&from, &to, &all).unwrap();
    let by = |id: &str| copied.iter().find(|i| i.id == id).unwrap();
    assert_eq!(by("boss-copy").at, Some([5.0, 6.0]));
    assert_eq!(by("arrow-1").from.as_deref(), Some("boss-copy"));
    assert_eq!(by("grab-1").src.as_deref(), Some("media/grab-1.png"));
    assert_eq!(std::fs::read(to.join("media/grab-1.png")).unwrap(), b"png");
    // Nothing is written until the caller puts them on the board.
    assert_eq!(load(tmp.path(), &to).items.len(), 1);
    // Only what's asked for comes, and an arrow without both its ends stays behind.
    let some = copy_items(&from, &to, &["boss".into(), "arrow-1".into()]).unwrap();
    assert_eq!(some.len(), 1);
    // On its own board, a copy is a duplicate with a fresh id and its own file.
    let dup = copy_items(&from, &from, &["grab-1".into()]).unwrap();
    assert_eq!(dup[0].id, "grab-1-copy");
    assert_eq!(dup[0].src.as_deref(), Some("media/grab-1-copy.png"));
}

#[test]
fn sub_plan_takes_a_group_with_what_is_inside_and_links_between() {
    let at = |mut i: Item, x: f64, y: f64| {
        i.at = Some([x, y]);
        i
    };
    let mut group = at(note("grp", ""), 0.0, 0.0);
    group.kind = ItemType::Group;
    group.size = Some([800.0, 500.0]);
    let link = |id: &str, a: &str, b: &str| {
        let mut i = note(id, "");
        i.kind = ItemType::Arrow;
        i.from = Some(a.into());
        i.to = Some(b.into());
        i
    };
    let mut q = at(note("q", "Which?"), 2000.0, 0.0);
    q.kind = ItemType::Question;
    q.about = Some("a".into());
    let board = Board {
        dir: "p".into(),
        items: vec![
            group,
            at(note("a", "A"), 40.0, 60.0),
            at(note("b", "B"), 300.0, 60.0),
            at(note("far", "Far"), 3000.0, 60.0),
            link("ab", "a", "b"),
            link("bfar", "b", "far"),
            q,
        ],
        ..Board::default()
    };
    let ids: Vec<&str> = read::sub_plan(&board, &["grp".into()])
        .iter()
        .map(|i| i.id.as_str())
        .collect();
    assert_eq!(ids, ["grp", "a", "b", "ab", "q"]);
    assert_eq!(read::sub_plan(&board, &["gone".into()]).len(), 0);
}

#[test]
fn mockup_picks_show_in_the_status_line() {
    let mut item = note("shop", "a shop screen");
    item.kind = ItemType::Mockup;
    item.picked.insert(
        "Which layout?".into(),
        vec!["Grid".into(), "Big icons".into()],
    );
    let json = serde_json::to_string(&item).unwrap();
    assert!(json.contains("\"picked\":{\"Which layout?\":[\"Grid\",\"Big icons\"]}"));
    let back: Item = serde_json::from_str(&json).unwrap();
    assert_eq!(back.picked, item.picked);
    let plain = serde_json::to_string(&note("n", "hi")).unwrap();
    assert!(!plain.contains("picked"));
    let line = describe(&Board::default(), &item);
    assert!(
        line.contains("picked for \"Which layout?\": Grid, Big icons"),
        "{line}"
    );
}

#[test]
fn part_keys_round_trip_and_refuse_bad_ids() {
    assert_eq!(part_key("features/pets"), "design:features/pets");
    assert_eq!(part_doc("design:features/pets"), Some("features/pets"));
    assert_eq!(
        part_of(".mosim/design/parts/features--pets/items/a.json").as_deref(),
        Some("design:features/pets")
    );
    assert_eq!(part_of(".mosim/design/board/items/a.json"), None);
    for bad in [
        "design:",
        "design:../x",
        "design:/x",
        "design:a//b",
        "design:a--b",
        "design:a b",
    ] {
        assert_eq!(part_doc(bad), None, "{bad}");
    }
}
