use alphadrop::{
    engine::{execute, plan},
    model::{Card, Media, Outcome, Profile},
};
use chrono::DateTime;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
use tempfile::TempDir;

struct Fixture {
    _temp: TempDir,
    cards: Vec<Card>,
    profile: Profile,
}
impl Fixture {
    fn new() -> Self {
        let t = tempfile::tempdir().unwrap();
        let cards = (1..=2)
            .map(|n| {
                let p = t.path().join(format!("card{n}"));
                fs::create_dir_all(&p).unwrap();
                Card {
                    id: n.to_string(),
                    root: p,
                    label: format!("fixture {n}"),
                    total: 0,
                    free: 0,
                }
            })
            .collect();
        let profile = Profile {
            id: "fixture".into(),
            name: "offline fixture".into(),
            root: t.path().join("library"),
            template: "{YYYY}/{YYYY}-{MM}-{DD}".into(),
            split: false,
            xml: false,
            proxy: false,
            mtime: true,
            clear_index: false,
        };
        Self {
            _temp: t,
            cards,
            profile,
        }
    }
    fn file(&self, card: usize, name: &str, kind: &str, bytes: &[u8], time: &str) -> Media {
        let p = self.cards[card]
            .root
            .join(if matches!(kind, "video" | "xml") {
                "PRIVATE/M4ROOT/CLIP"
            } else {
                "DCIM/100MSDCF"
            })
            .join(name);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, bytes).unwrap();
        Media {
            card: self.cards[card].id.clone(),
            path: p,
            name: name.into(),
            kind: kind.into(),
            size: bytes.len() as u64,
            time: DateTime::parse_from_rfc3339(time).unwrap(),
            time_source: "fixture".into(),
            readonly: false,
        }
    }
    fn plan(&self, media: Vec<Media>) -> Vec<alphadrop::model::Item> {
        plan(&self.cards, media, &self.profile, &AtomicBool::new(false)).unwrap()
    }
    fn run(&self, items: &[alphadrop::model::Item], clean: &[String], existing: bool) -> Outcome {
        let mut out = Outcome::default();
        execute(
            &self.cards,
            items,
            &self.profile,
            clean,
            existing,
            &AtomicBool::new(false),
            |_| {},
            &mut out,
        )
        .unwrap();
        out
    }
}
const T: &str = "2026-04-05T18:22:10+08:00";
fn clean() -> Vec<String> {
    vec!["1".into(), "2".into()]
}
fn tmp_of(path: &Path) -> PathBuf {
    let mut p = path.as_os_str().to_owned();
    p.push(".alphadrop.tmp");
    PathBuf::from(p)
}

#[test]
fn custom_archive_layout_preserves_date_and_file_bytes() {
    let mut f = Fixture::new();
    f.profile.template = r"旅拍 {YYYY}\{YY}-{MM}-{DD}/{M}月{D}日".into();
    f.profile.split = true;
    let at = "2026-06-08T00:12:00+08:00";
    let media = vec![
        f.file(0, "DSC00001.ARW", "raw", b"raw", at),
        f.file(1, "DSC00001.JPG", "jpg", b"jpg", at),
        f.file(0, "C0001.MP4", "video", b"video", at),
    ];
    let items = f.plan(media);
    let out = f.run(&items, &[], false);
    assert_eq!(out.written.len(), 3);
    let day = f.profile.root.join("旅拍 2026/26-06-08/6月8日");
    for (name, data) in [
        ("RAW/DSC00001.ARW", "raw"),
        ("JPG/DSC00001.JPG", "jpg"),
        ("Video/C0001.MP4", "video"),
    ] {
        assert_eq!(fs::read(day.join(name)).unwrap(), data.as_bytes());
    }
}

#[test]
fn shoot_note_is_literal_normalized_and_used_for_dedup() {
    let mut f = Fixture::new();
    f.profile.split = true;
    let media = f.file(0, "DSC00001.JPG", "jpg", b"note", T);
    let plan_note = |note: &str| {
        alphadrop::engine::plan_with_note(
            &f.cards,
            vec![media.clone()],
            &f.profile,
            &AtomicBool::new(false),
            note,
        )
        .unwrap()
    };
    let items = plan_note("  西湖<>:\"/\\|?*\n约拍 . .  ");
    let target = f
        .profile
        .root
        .join("2026/2026-04-05 西湖约拍/JPG/DSC00001.JPG");
    assert!(items[0]
        .target
        .ends_with(r"2026\2026-04-05 西湖约拍\JPG\DSC00001.JPG"));
    assert!(!target.exists());
    assert_eq!(f.run(&items, &[], false).written.len(), 1);
    assert_eq!(fs::read(&target).unwrap(), b"note");
    assert_eq!(plan_note("西湖约拍")[0].action, "exists");
    assert_eq!(plan_note("")[0].action, "new");
    assert_eq!(
        plan_note(" . /..\\  ")[0].target,
        f.plan(vec![media.clone()])[0].target
    );
    assert!(plan_note("../{YYYY}")[0]
        .target
        .ends_with(r"2026\2026-04-05 ..{YYYY}\JPG\DSC00001.JPG"));
}

#[test]
fn rejects_invalid_archive_layouts_without_writing() {
    let mut f = Fixture::new();
    let image = f.file(0, "DSC00001.JPG", "jpg", b"photo", T);
    for template in [
        "",
        "{YYY}",
        "/{YYYY}",
        "{YYYY}//{M}",
        "../{D}",
        "CON",
        "LPT1.jpg",
        "D:/photos",
        "bad.",
        "folder/",
    ] {
        f.profile.template = template.into();
        assert!(
            plan(
                &f.cards,
                vec![image.clone()],
                &f.profile,
                &AtomicBool::new(false)
            )
            .is_err(),
            "{template}"
        );
    }
    assert!(!f.profile.root.exists());
}

#[test]
fn large_video_verify_progress_counts_read_write_and_cleanup_bytes() {
    let f = Fixture::new();
    let size = 2 * 1024 * 1024 + 37;
    let m = f.file(0, "C0001.MP4", "video", &vec![7; size], T);
    let items = f.plan(vec![m]);
    let events = std::cell::RefCell::new(Vec::new());
    let mut out = Outcome::default();
    execute(
        &f.cards,
        &items,
        &f.profile,
        &["1".into()],
        false,
        &AtomicBool::new(false),
        |p| events.borrow_mut().push(p),
        &mut out,
    )
    .unwrap();
    let events = events.into_inner();
    let total = size as u64 * 5;
    assert!(events.iter().all(|p| p.total == total && p.done <= p.total));
    assert!(events.windows(2).all(|p| p[0].done <= p[1].done));
    for phase in ["copy", "verify", "clean-target", "clean-source"] {
        let e: Vec<_> = events.iter().filter(|p| p.phase == phase).collect();
        assert_eq!(e.first().unwrap().file_done, 0, "{phase}");
        assert_eq!(e.last().unwrap().file_done, size as u64, "{phase}");
        assert!(
            e.iter()
                .any(|p| p.file_done > 0 && p.file_done < size as u64),
            "{phase} must report at least the first block"
        );
        assert!(
            e.len() <= 4,
            "short cached reads should be throttled, {phase}"
        );
    }
    assert_eq!(
        events.iter().find(|p| p.phase == "verify").unwrap().done,
        size as u64 * 2
    );
    assert!(events
        .iter()
        .filter(|p| p.phase == "copy" || p.phase == "verify")
        .all(|p| p.done < p.total));
    assert_eq!(events.last().unwrap().done, total);
    assert_eq!(out.deleted.len(), 1);
}
#[test]
fn existing_large_file_and_cleanup_have_independent_hash_progress() {
    let f = Fixture::new();
    let size = 2 * 1024 * 1024 + 1;
    let m = f.file(0, "C0001.MP4", "video", &vec![8; size], T);
    f.run(&f.plan(vec![m.clone()]), &[], false);
    let items = f.plan(vec![m]);
    let events = std::cell::RefCell::new(Vec::new());
    let mut out = Outcome::default();
    execute(
        &f.cards,
        &items,
        &f.profile,
        &["1".into()],
        true,
        &AtomicBool::new(false),
        |p| events.borrow_mut().push(p),
        &mut out,
    )
    .unwrap();
    let events = events.into_inner();
    assert!(events
        .iter()
        .all(|p| p.total == size as u64 * 4 && p.done <= p.total));
    for phase in [
        "existing-source",
        "existing-target",
        "clean-target",
        "clean-source",
    ] {
        let e: Vec<_> = events.iter().filter(|p| p.phase == phase).collect();
        assert_eq!(e.first().unwrap().file_done, 0, "{phase}");
        assert_eq!(e.last().unwrap().file_done, size as u64, "{phase}");
        assert!(e
            .iter()
            .any(|p| p.file_done > 0 && p.file_done < size as u64));
    }
    assert_eq!(events.last().unwrap().done, size as u64 * 4);
}
#[test]
fn cancellation_during_readback_and_cleanup_hash_preserves_sources() {
    for cancel_phase in ["verify", "clean-target", "clean-source"] {
        let f = Fixture::new();
        let m = f.file(0, "C0001.MP4", "video", &vec![9; 2 * 1024 * 1024 + 1], T);
        let items = f.plan(vec![m.clone()]);
        let mut out = Outcome::default();
        let cancel = AtomicBool::new(false);
        assert!(execute(
            &f.cards,
            &items,
            &f.profile,
            &["1".into()],
            false,
            &cancel,
            |p| {
                if p.phase == cancel_phase && p.file_done > 0 {
                    cancel.store(true, Ordering::Relaxed);
                }
            },
            &mut out
        )
        .is_err());
        assert!(m.path.exists());
        assert!(out.deleted.is_empty());
        assert!(!tmp_of(&items[0].target).exists());
    }
}

#[test]
fn single_jpg_both_templates_and_local_date() {
    for (template, suffix) in [
        ("{YYYY}/{YYYY}-{MM}-{DD}", "2026/2026-04-05/DSC00001.JPG"),
        ("{YYYY}-{M}-{D}", "2026-4-5/DSC00001.JPG"),
    ] {
        let mut f = Fixture::new();
        f.profile.template = template.into();
        let m = f.file(
            0,
            "DSC00001.JPG",
            "jpg",
            b"jpg",
            "2026-04-05T00:01:00+08:00",
        );
        let items = f.plan(vec![m]);
        assert!(
            items[0].expected.is_none(),
            "unique new items must not be hashed during planning"
        );
        assert!(items[0].target.ends_with(suffix));
        let out = f.run(&items, &[], false);
        assert_eq!(out.written.len(), 1);
        assert_eq!(fs::read(&out.written[0]).unwrap(), b"jpg");
    }
}
#[test]
fn raw_jpg_pair_crosses_midnight_and_sets_raw_mtime() {
    let f = Fixture::new();
    let raw = f.file(
        0,
        "DSC01234.ARW",
        "raw",
        b"raw",
        "2026-04-05T23:59:59+08:00",
    );
    let jpg = f.file(
        1,
        "DSC01234.JPG",
        "jpg",
        b"jpg",
        "2026-04-06T00:00:01+08:00",
    );
    let items = f.plan(vec![raw.clone(), jpg]);
    assert_eq!(items[0].group, items[1].group);
    assert!(items.iter().all(|i| i.date == "2026-04-05"));
    let out = f.run(&items, &[], false);
    assert_eq!(out.written.len(), 2);
    let target = items.iter().find(|i| i.sources[0].kind == "raw").unwrap();
    assert_eq!(
        fs::metadata(&target.target)
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64,
        raw.time.timestamp()
    );
}
#[test]
fn double_card_raw_and_jpg_are_written_once() {
    let f = Fixture::new();
    let mut media = vec![];
    for c in 0..2 {
        media.push(f.file(c, "DSC00001.ARW", "raw", b"raw", T));
        media.push(f.file(c, "DSC00001.JPG", "jpg", b"jpg", T));
    }
    let items = f.plan(media);
    assert_eq!(items.len(), 2);
    assert!(items.iter().all(|i| i.sources.len() == 2 && !i.conflict));
    let out = f.run(&items, &[], false);
    assert_eq!(out.written.len(), 2);
    assert!(out
        .written
        .iter()
        .all(|p| !p.file_name().unwrap().to_string_lossy().contains("_2")));
}
#[test]
fn mixed_single_split_backup_video_xml_proxy() {
    let mut f = Fixture::new();
    f.profile.xml = true;
    f.profile.proxy = true;
    let mut media = vec![
        f.file(0, "DSC00001.JPG", "jpg", b"one", T),
        f.file(0, "DSC00002.ARW", "raw", b"raw", T),
        f.file(1, "DSC00002.JPG", "jpg", b"jpg", T),
        f.file(0, "C0001.MP4", "video", b"mp4", T),
        f.file(0, "C0001M01.XML", "xml", b"xml", T),
        f.file(1, "C0001S03.MP4", "proxy", b"proxy", T),
    ];
    for c in 0..2 {
        media.push(f.file(c, "DSC00003.ARW", "raw", b"backup raw", T));
        media.push(f.file(c, "DSC00003.JPG", "jpg", b"backup jpg", T));
    }
    let items = f.plan(media);
    assert_eq!(items.len(), 8);
    let video: Vec<_> = items
        .iter()
        .filter(|i| i.sources[0].name.starts_with('C'))
        .collect();
    assert!(video.iter().all(|i| i.group == video[0].group));
    assert_eq!(f.run(&items, &[], false).written.len(), 8);
}
#[test]
fn optional_sidecars_are_excluded() {
    let f = Fixture::new();
    let items = f.plan(vec![
        f.file(0, "C0001.MP4", "video", b"mp4", T),
        f.file(0, "C0001M01.XML", "xml", b"xml", T),
        f.file(1, "C0001S03.MP4", "proxy", b"proxy", T),
    ]);
    assert_eq!(items.len(), 1);
}
#[test]
fn crosscard_different_content_gets_suffix() {
    let f = Fixture::new();
    let items = f.plan(vec![
        f.file(0, "DSC00001.JPG", "jpg", b"aaa", T),
        f.file(1, "DSC00001.JPG", "jpg", b"bbb", T),
    ]);
    assert_eq!(items.len(), 2);
    assert!(items
        .iter()
        .any(|i| i.conflict && i.target.file_name().unwrap() == "DSC00001_2.JPG"));
    let out = f.run(&items, &[], false);
    assert_eq!(out.written.len(), 2);
}
#[test]
fn existing_same_content_is_skipped_but_not_cleaned_by_default() {
    let f = Fixture::new();
    let m = f.file(0, "DSC00001.JPG", "jpg", b"jpg", T);
    let original = f.plan(vec![m.clone()]);
    f.run(&original, &[], false);
    let items = f.plan(vec![m.clone()]);
    assert_eq!(items[0].action, "exists");
    let out = f.run(&items, &clean(), false);
    assert!(out.written.is_empty());
    assert_eq!(out.existing.len(), 1);
    assert!(m.path.exists());
}
#[test]
fn target_conflict_renames_entire_group() {
    let f = Fixture::new();
    let raw = f.file(0, "DSC00001.ARW", "raw", b"raw", T);
    let jpg = f.file(1, "DSC00001.JPG", "jpg", b"jpg", T);
    let original = f.plan(vec![raw.clone(), jpg.clone()]);
    fs::create_dir_all(original[0].target.parent().unwrap()).unwrap();
    for i in &original {
        fs::write(
            &i.target,
            if i.sources[0].kind == "raw" {
                b"old"
            } else {
                b"jpg"
            },
        )
        .unwrap();
    }
    let items = f.plan(vec![raw, jpg]);
    assert!(items
        .iter()
        .all(|i| i.conflict && i.target.file_stem().unwrap() == "DSC00001_2"));
    f.run(&items, &[], false);
    assert_eq!(fs::read(&original[0].target).unwrap(), b"old");
}
#[test]
fn selected_card_only_and_independent_duplicate_source_verification() {
    let f = Fixture::new();
    let a = f.file(0, "DSC00001.JPG", "jpg", b"jpg", T);
    let b = f.file(1, "DSC00001.JPG", "jpg", b"jpg", T);
    let items = f.plan(vec![a.clone(), b.clone()]);
    let out = f.run(&items, &["1".into()], false);
    assert_eq!(out.deleted, vec![a.path.clone()]);
    assert!(!a.path.exists());
    assert!(b.path.exists());
}
#[test]
fn clean_existing_requires_exact_source_hash() {
    let f = Fixture::new();
    let a = f.file(0, "DSC00001.JPG", "jpg", b"jpg", T);
    let b = f.file(1, "DSC00001.JPG", "jpg", b"jpg", T);
    f.run(&f.plan(vec![a.clone(), b.clone()]), &[], false);
    let items = f.plan(vec![a.clone(), b.clone()]);
    let out = f.run(&items, &clean(), true);
    assert_eq!(out.deleted.len(), 2);
    assert_eq!(out.existing.len(), 1);
    assert!(!a.path.exists() && !b.path.exists());
}
#[test]
fn protected_source_is_never_deleted() {
    let f = Fixture::new();
    let m = f.file(0, "DSC00001.JPG", "jpg", b"jpg", T);
    let mut perms = fs::metadata(&m.path).unwrap().permissions();
    perms.set_readonly(true);
    fs::set_permissions(&m.path, perms.clone()).unwrap();
    let items = f.plan(vec![m.clone()]);
    let out = f.run(&items, &clean(), false);
    assert_eq!(out.protected, vec![m.path.clone()]);
    assert!(m.path.exists());
    #[allow(clippy::permissions_set_readonly_false)]
    perms.set_readonly(false);
    fs::set_permissions(m.path, perms).unwrap();
}
#[test]
fn corrupted_temp_stops_batch_and_preserves_both_cards() {
    let f = Fixture::new();
    let a = f.file(0, "DSC00001.JPG", "jpg", b"jpg", T);
    let b = f.file(1, "DSC00001.JPG", "jpg", b"jpg", T);
    let items = f.plan(vec![a.clone(), b.clone()]);
    let mut out = Outcome::default();
    let result = execute(
        &f.cards,
        &items,
        &f.profile,
        &clean(),
        false,
        &AtomicBool::new(false),
        |p| {
            if p.phase == "verify" && p.file_done == 0 {
                fs::write(&p.path, b"bad").unwrap();
            }
        },
        &mut out,
    );
    assert!(result.is_err());
    assert!(a.path.exists() && b.path.exists());
    assert!(out.deleted.is_empty());
    assert!(!items[0].target.exists() && !tmp_of(&items[0].target).exists());
}
#[test]
fn cancellation_removes_temp_and_never_cleans() {
    let f = Fixture::new();
    let a = f.file(0, "DSC00001.JPG", "jpg", &vec![4; 2 * 1024 * 1024], T);
    let items = f.plan(vec![a.clone()]);
    let cancel = AtomicBool::new(false);
    let mut out = Outcome::default();
    assert!(execute(
        &f.cards,
        &items,
        &f.profile,
        &clean(),
        false,
        &cancel,
        |p| {
            if p.phase == "copy" && p.file_done > 0 {
                cancel.store(true, Ordering::Relaxed);
            }
        },
        &mut out
    )
    .is_err());
    assert!(a.path.exists());
    assert!(out.deleted.is_empty());
    assert!(!items[0].target.exists() && !tmp_of(&items[0].target).exists());
}
#[test]
fn later_copy_failure_preserves_all_sources_and_completed_outputs() {
    let f = Fixture::new();
    let a = f.file(0, "DSC00001.JPG", "jpg", b"one", T);
    let b = f.file(1, "DSC00002.JPG", "jpg", b"two", T);
    let items = f.plan(vec![a.clone(), b.clone()]);
    let mut out = Outcome::default();
    assert!(execute(
        &f.cards,
        &items,
        &f.profile,
        &clean(),
        false,
        &AtomicBool::new(false),
        |p| {
            if p.phase == "verify" && p.file_done == 0 && p.path.contains("DSC00002") {
                fs::write(p.path, b"bad").unwrap();
            }
        },
        &mut out
    )
    .is_err());
    assert!(a.path.exists() && b.path.exists());
    assert_eq!(out.written.len(), 1);
    assert!(out.written[0].exists());
    assert!(out.deleted.is_empty());
}
#[test]
fn source_replacement_after_plan_is_rejected() {
    let f = Fixture::new();
    let m = f.file(0, "DSC00001.JPG", "jpg", b"jpg", T);
    let items = f.plan(vec![m.clone()]);
    fs::remove_file(&m.path).unwrap();
    fs::write(&m.path, b"new").unwrap();
    let mut out = Outcome::default();
    assert!(execute(
        &f.cards,
        &items,
        &f.profile,
        &clean(),
        false,
        &AtomicBool::new(false),
        |_| {},
        &mut out
    )
    .is_err());
    assert!(m.path.exists());
    assert!(out.written.is_empty() && out.deleted.is_empty());
}
#[test]
fn new_target_after_plan_is_never_overwritten() {
    let f = Fixture::new();
    let m = f.file(0, "DSC00001.JPG", "jpg", b"jpg", T);
    let items = f.plan(vec![m]);
    fs::create_dir_all(items[0].target.parent().unwrap()).unwrap();
    fs::write(&items[0].target, b"arrived later").unwrap();
    let mut out = Outcome::default();
    assert!(execute(
        &f.cards,
        &items,
        &f.profile,
        &[],
        false,
        &AtomicBool::new(false),
        |_| {},
        &mut out
    )
    .is_err());
    assert_eq!(fs::read(&items[0].target).unwrap(), b"arrived later");
}
#[test]
fn traversal_and_source_destination_overlap_are_rejected() {
    let mut f = Fixture::new();
    let m = f.file(0, "DSC00001.JPG", "jpg", b"jpg", T);
    f.profile.template = "../escape".into();
    assert!(plan(
        &f.cards,
        vec![m.clone()],
        &f.profile,
        &AtomicBool::new(false)
    )
    .is_err());
    f.profile.template = "{YYYY}".into();
    f.profile.root = f.cards[0].root.join("library");
    assert!(plan(&f.cards, vec![m], &f.profile, &AtomicBool::new(false)).is_err());
}
#[test]
fn forged_source_outside_card_is_rejected() {
    let f = Fixture::new();
    let mut m = f.file(0, "DSC00001.JPG", "jpg", b"jpg", T);
    m.card = "2".into();
    assert!(plan(&f.cards, vec![m], &f.profile, &AtomicBool::new(false)).is_err());
}
#[test]
fn index_cleanup_archives_and_independently_verifies_originals() {
    let mut f = Fixture::new();
    f.profile.clear_index = true;
    let m = f.file(0, "DSC00001.JPG", "jpg", b"jpg", T);
    let index = f.cards[0].root.join("AVF_INFO/inner/database.bin");
    fs::create_dir_all(index.parent().unwrap()).unwrap();
    fs::write(&index, b"original database").unwrap();
    let out = f.run(&f.plan(vec![m]), &["1".into()], false);
    assert!(!f.cards[0].root.join("AVF_INFO").exists());
    let archive = fs::read_dir(&f.profile.root)
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| {
            p.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with(".alphadrop-index-")
        })
        .unwrap();
    assert_eq!(
        fs::read(archive.join("AVF_INFO/inner/database.bin")).unwrap(),
        b"original database"
    );
    assert!(out.warnings.iter().any(|s| s.contains("逐件归档")));
}
#[test]
fn index_is_preserved_when_unknown_or_unselected_media_remains() {
    let mut f = Fixture::new();
    f.profile.clear_index = true;
    let m = f.file(0, "DSC00001.JPG", "jpg", b"jpg", T);
    let index = f.cards[0].root.join("AVF_INFO/database.bin");
    fs::create_dir_all(index.parent().unwrap()).unwrap();
    fs::write(&index, b"database").unwrap();
    fs::write(f.cards[0].root.join("unknown.bin"), b"unknown").unwrap();
    let out = f.run(&f.plan(vec![m]), &["1".into()], false);
    assert!(index.exists());
    assert!(out.warnings.iter().any(|s| s.contains("未知文件")));
}
#[test]
fn index_is_preserved_with_unselected_or_protected_media() {
    for protected in [false, true] {
        let mut f = Fixture::new();
        f.profile.clear_index = true;
        let mut m = f.file(0, "DSC00001.JPG", "jpg", b"jpg", T);
        m.readonly = protected;
        let index = f.cards[0].root.join("AVF_INFO/database.bin");
        fs::create_dir_all(index.parent().unwrap()).unwrap();
        fs::write(&index, b"database").unwrap();
        let items = if protected {
            f.plan(vec![m.clone()])
        } else {
            vec![]
        };
        let out = f.run(&items, &["1".into()], false);
        assert!(index.exists() && m.path.exists());
        assert!(out.warnings.iter().any(|s| s.contains("保留索引")));
    }
}
#[test]
fn mediapro_xml_is_conservatively_preserved_and_forbids_index_cleanup() {
    let mut f = Fixture::new();
    f.profile.clear_index = true;
    let index = f.cards[0].root.join("AVF_INFO/database.bin");
    fs::create_dir_all(index.parent().unwrap()).unwrap();
    fs::write(&index, b"database").unwrap();
    let mediapro = f.cards[0].root.join("PRIVATE/M4ROOT/MEDIAPRO.XML");
    fs::create_dir_all(mediapro.parent().unwrap()).unwrap();
    fs::write(&mediapro, b"metadata").unwrap();
    f.run(&[], &["1".into()], false);
    assert_eq!(fs::read(index).unwrap(), b"database");
    assert_eq!(fs::read(mediapro).unwrap(), b"metadata");
}
#[test]
fn index_archive_cancel_leaves_index_originals_intact() {
    let mut f = Fixture::new();
    f.profile.clear_index = true;
    let index = f.cards[0].root.join("AVF_INFO/database.bin");
    fs::create_dir_all(index.parent().unwrap()).unwrap();
    fs::write(&index, b"database").unwrap();
    let cancel = AtomicBool::new(false);
    let mut out = Outcome::default();
    let result = execute(
        &f.cards,
        &[],
        &f.profile,
        &["1".into()],
        false,
        &cancel,
        |p| {
            if p.phase == "index-verify" {
                cancel.store(true, Ordering::Relaxed);
            }
        },
        &mut out,
    );
    assert!(result.is_err());
    assert_eq!(fs::read(index).unwrap(), b"database");
    assert!(out.deleted.is_empty());
}
#[test]
fn corrupt_index_archive_does_not_delete_original() {
    let mut f = Fixture::new();
    f.profile.clear_index = true;
    let index = f.cards[0].root.join("AVF_INFO/database.bin");
    fs::create_dir_all(index.parent().unwrap()).unwrap();
    fs::write(&index, b"database").unwrap();
    let mut out = Outcome::default();
    execute(
        &f.cards,
        &[],
        &f.profile,
        &["1".into()],
        false,
        &AtomicBool::new(false),
        |p| {
            if p.phase == "index-verify" {
                fs::write(p.path, b"corrupted archive").unwrap();
            }
        },
        &mut out,
    )
    .unwrap();
    assert_eq!(fs::read(index).unwrap(), b"database");
    assert!(out.warnings.iter().any(|s| s.contains("归档核验失败")));
}
#[test]
fn split_profile_keeps_shot_suffix_synchronized_across_folders() {
    let mut f = Fixture::new();
    f.profile.split = true;
    let raw = f.file(0, "DSC00001.ARW", "raw", b"raw", T);
    let jpg = f.file(1, "DSC00001.JPG", "jpg", b"jpg", T);
    let first = f.plan(vec![raw.clone(), jpg.clone()]);
    let jpg_target = &first
        .iter()
        .find(|i| i.sources[0].kind == "jpg")
        .unwrap()
        .target;
    fs::create_dir_all(jpg_target.parent().unwrap()).unwrap();
    fs::write(jpg_target, b"different jpeg").unwrap();
    let items = f.plan(vec![raw, jpg]);
    assert!(items
        .iter()
        .all(|i| i.target.file_stem().unwrap() == "DSC00001_2"));
    assert!(items
        .iter()
        .any(|i| i.target.parent().unwrap().ends_with("RAW")));
    assert!(items
        .iter()
        .any(|i| i.target.parent().unwrap().ends_with("JPG")));
    f.run(&items, &[], false);
}
#[cfg(windows)]
#[test]
fn windows_case_variant_nested_destination_is_rejected() {
    let mut f = Fixture::new();
    let m = f.file(0, "DSC00001.JPG", "jpg", b"jpg", T);
    f.profile.root =
        PathBuf::from(f.cards[0].root.to_string_lossy().to_ascii_uppercase()).join("new library");
    assert!(plan(&f.cards, vec![m], &f.profile, &AtomicBool::new(false)).is_err());
}
#[cfg(unix)]
#[test]
fn symlink_source_and_target_parent_are_rejected() {
    use std::os::unix::fs::symlink;
    let f = Fixture::new();
    let m = f.file(0, "DSC00001.JPG", "jpg", b"jpg", T);
    let items = f.plan(vec![m.clone()]);
    let elsewhere = f._temp.path().join("elsewhere");
    fs::create_dir_all(&elsewhere).unwrap();
    fs::create_dir_all(&f.profile.root).unwrap();
    symlink(&elsewhere, f.profile.root.join("2026")).unwrap();
    let mut out = Outcome::default();
    assert!(execute(
        &f.cards,
        &items,
        &f.profile,
        &clean(),
        false,
        &AtomicBool::new(false),
        |_| {},
        &mut out
    )
    .is_err());
    assert!(m.path.exists());
}
