use super::*;
#[test]
#[ignore = "Set ALPHADROP_HDR_SAMPLE to an offline, paired JPEG"]
fn real_pair() {
    let jpg = PathBuf::from(std::env::var_os("ALPHADROP_HDR_SAMPLE").unwrap());
    let raw = std::env::var_os("ALPHADROP_HDR_RAW")
        .map(PathBuf::from)
        .unwrap_or_else(|| jpg.with_extension("ARW"));
    let a = fs::read(&raw).unwrap();
    let b = fs::read(&jpg).unwrap();
    if std::env::var_os("ALPHADROP_HDR_RAW").is_none() {
        check_metadata(&raw, &jpg).unwrap();
        println!("{}", sensor::describe(&raw, &jpg).unwrap());
    }
    let now = std::time::Instant::now();
    let encoded = codec::encode(&a, &b, Strength::Normal).unwrap();
    let elapsed = now.elapsed();
    let soft = codec::encode(&a, &b, Strength::Soft).unwrap();
    let strong = codec::encode(&a, &b, Strength::Strong).unwrap();
    for variant in [&soft, &strong] {
        verify::verify(&b, variant).unwrap();
    }
    assert_ne!(soft, strong);
    assert!(verify::is_hdr(&encoded));
    assert!(!verify::is_hdr(&b));
    let start = std::time::Instant::now();
    verify::verify(&b, &encoded).unwrap();
    let serial = start.elapsed();
    let start = std::time::Instant::now();
    verify::verify_parallel(&b, &encoded, 8).unwrap();
    println!("verify_serial_ms={} verify_8_lanes_ms={}", serial.as_millis(), start.elapsed().as_millis());
    println!(
        "encode_ms={} total_ms={} bytes={} hash={}",
        elapsed.as_millis(),
        now.elapsed().as_millis(),
        encoded.len(),
        blake3::hash(&encoded)
    );
    let mut broken = encoded.clone();
    broken.truncate(encoded.len() - 30);
    assert!(verify::verify(&b, &broken).is_err());
    assert!(verify::verify_parallel(&b, &broken, 8).is_err());
    assert_eq!(blake3::hash(&a), blake3::hash(&fs::read(raw).unwrap()));
    assert_eq!(blake3::hash(&b), blake3::hash(&fs::read(jpg).unwrap()));
}

#[test]
fn never_match_by_name_or_file_time_alone() {
    let d = tempfile::tempdir().unwrap();
    let source = |raw: bool, card: usize, dir: &str| {
        let path = d
            .path()
            .join(dir)
            .join(if raw { "DSC00001.ARW" } else { "DSC00001.JPG" });
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"damaged").unwrap();
        Source {
            path: path.clone(),
            target: path,
            dir: dir.into(),
            raw,
            card,
            hash: "".into(),
        }
    };
    for input in [
        vec![source(true, 1, "A"), source(false, 1, "A")],
        vec![source(true, 1, "A"), source(false, 1, "B")],
        vec![
            source(true, 1, "A"),
            source(true, 2, "B"),
            source(false, 3, "C"),
        ],
        vec![source(false, 1, "UHDR")],
        vec![source(true, 1, "A")],
    ] {
        let (rows, pairs) = prepare(d.path(), input, &[], Location::default(), Strength::default());
        assert!(pairs.is_empty());
        assert!(!rows.is_empty());
    }
    assert!(codec::encode(b"broken", b"bad", Strength::Normal).is_err());
}
#[test]
#[ignore = "Set ALPHADROP_HDR_SAMPLE to the first of seven consecutive offline pairs"]
fn mixed_batch() {
    let dir = PathBuf::from(std::env::var_os("ALPHADROP_HDR_SAMPLE").unwrap())
        .parent()
        .unwrap()
        .to_owned();
    let d = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(d.path()).unwrap();
    let mut samples = Vec::new();
    for n in 31..=37 {
        let jpg = dir.join(format!("DSC019{n}.JPG"));
        let raw = jpg.with_extension("ARW");
        let a = root.join(raw.file_name().unwrap());
        let b = root.join(jpg.file_name().unwrap());
        fs::copy(&raw, &a).unwrap();
        fs::copy(&jpg, &b).unwrap();
        check_metadata(&a, &b).unwrap();
        samples.push(Pair {
            root: root.clone(),
            raw_hash: digest(&a).unwrap(),
            jpg_hash: digest(&b).unwrap(),
            raw: a,
            jpg: b,
            destination: root.join("UHDR").join(jpg.file_name().unwrap()),
            cross: false,
            library: true,
            picked_folder: false,
            location: Location::default(),
            strength: Strength::default(),
        });
    }
    for n in 38..=40 {
        let j = fs::read(dir.join(format!("DSC019{n}.JPG"))).unwrap();
        assert!(verify::is_hdr(&j));
        assert_eq!(
            image::load_from_memory(verify::gain(&j).unwrap())
                .unwrap()
                .width(),
            462
        );
    }
    let file = |raw: bool, card: usize| Source {
        path: if raw {
            samples[0].raw.clone()
        } else {
            samples[0].jpg.clone()
        },
        target: if raw {
            samples[0].raw.clone()
        } else {
            samples[0].jpg.clone()
        },
        dir: "101MSDCF".into(),
        raw,
        card,
        hash: String::new(),
    };
    let (rows, pairs) = prepare(&root, vec![file(true, 1), file(false, 2)], &[], Location::default(), Strength::default());
    assert_eq!(rows[0].state, "cross");
    assert!(pairs[0].cross);
    let (_, pairs) = prepare(
        &root,
        vec![file(true, 1), file(false, 1), file(true, 2), file(false, 2)],
        &[], Location::default(), Strength::default(),
    );
    assert_eq!(pairs.len(), 2);
    assert_ne!(pairs[0].destination, pairs[1].destination);
    fs::create_dir(root.join("UHDR")).unwrap();
    let prior = &samples[0].destination;
    fs::write(prior, b"historical").unwrap();
    let mut good = 0;
    let mut failures = 0;
    let mut cancelled = 0;
    let mut timings = Vec::new();
    let start = std::time::Instant::now();
    for i in 0..100 {
        let mut p = samples[i % 7].clone();
        match i % 10 {
            0 | 1 => {
                p.jpg = samples[(i + 1) % 7].jpg.clone();
                p.jpg_hash = samples[(i + 1) % 7].jpg_hash.clone();
            }
            2 | 3 => p.raw_hash = "stale".into(),
            4 => p.jpg = root.join("missing.JPG"),
            5 => p.destination = root.join("original.JPG"),
            6 => p.raw = root.join("UHT/backup.ARW"),
            _ => {}
        }
        let now = std::time::Instant::now();
        let result = process(&p, || 4, || i % 10 != 7, |raw, jpg| codec::encode(raw, jpg, p.strength))
            .and_then(|pending| pending.publish(&p.destination));
        match i % 10 {
            0..=6 => {
                assert!(result.is_err());
                failures += 1;
            }
            7 => {
                assert_eq!(result.unwrap_err(), "已取消");
                cancelled += 1;
            }
            _ => {
                let (out, hash) = result.unwrap();
                assert_eq!(digest(&out).unwrap(), hash);
                good += 1;
                timings.push(now.elapsed().as_millis());
            }
        }
    }
    timings.sort();
    println!(
        "batch=100 good={good} blocked={failures} cancelled={cancelled} total_ms={} p50={} p95={}",
        start.elapsed().as_millis(),
        timings[9],
        timings[18]
    );
    assert_eq!(fs::read(prior).unwrap(), b"historical");
    assert_eq!(fs::read_dir(root.join("UHDR")).unwrap().count(), 8);
    for p in samples {
        assert_eq!(digest(&p.raw).unwrap(), p.raw_hash);
        assert_eq!(digest(&p.jpg).unwrap(), p.jpg_hash);
    }
}

// Small deterministic sensor fixtures. ARW2 stores 32 pixels per packet,
// split into two 16-pixel parity blocks with 11-bit min/max and 7-bit deltas.
fn signal(lossy: bool) -> Vec<u8> {
    const W: u32 = 768;
    const H: u32 = 512;
    let mut bytes = vec![0; 256];
    bytes[..10].copy_from_slice(b"II*\0\x08\0\0\0\x06\0");
    let stride = if lossy { 1 } else { 2 };
    let entries: [(u16, u16, u32, u32); 6] = [
        (256, 4, 1, W),
        (257, 4, 1, H),
        (259, 3, 1, if lossy { 32767 } else { 1 }),
        (273, 4, 1, 256),
        (279, 4, 1, W * H * stride),
        (0x7010, 3, 4, 128),
    ];
    for (i, (tag, ty, count, value)) in entries.into_iter().enumerate() {
        let mut dst = &mut bytes[10 + 12 * i..];
        dst.write_all(&tag.to_le_bytes()).unwrap();
        dst.write_all(&ty.to_le_bytes()).unwrap();
        dst.write_all(&count.to_le_bytes()).unwrap();
        dst.write_all(&value.to_le_bytes()).unwrap();
    }
    for (i, n) in [8000u16, 10400, 12900, 14100].into_iter().enumerate() {
        bytes[128 + i * 2..130 + i * 2].copy_from_slice(&n.to_le_bytes());
    }
    for y in 0..H {
        for x in (0..W).step_by(32) {
            let value = 300 + ((x * 900 / W) + (y * 600 / H));
            if lossy {
                let mut packet = [0; 16];
                packet[..4].copy_from_slice(&(value + 1 | value << 11 | 1 << 26).to_le_bytes());
                bytes.extend_from_slice(&packet);
                bytes.extend_from_slice(&packet);
            } else {
                for _ in 0..32 {
                    bytes.extend_from_slice(&((value * 6) as u16).to_le_bytes());
                }
            }
        }
    }
    bytes
}
fn render(width: u32, height: u32, inverse: bool) -> Vec<u8> {
    let img = image::RgbImage::from_fn(width, height, |x, y| {
        let luma = (30 + x * 120 / width + y * 90 / height) as u8;
        image::Rgb([if inverse { 255 - luma } else { luma }; 3])
    });
    let mut jpg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg, 92)
        .encode_image(&img)
        .unwrap();
    jpg
}
#[test]
fn unequal_sizes_arw2_and_uncompressed_keep_jpeg_resolution() {
    for lossy in [false, true] {
        let raw = signal(lossy);
        for (w, h) in [(1152, 768), (384, 256), (768, 432)] {
            let jpg = render(w, h, false);
            let out = codec::encode(&raw, &jpg, Strength::Normal).unwrap();
            verify::verify(&jpg, &out).unwrap();
            let result = image::load_from_memory(&out).unwrap();
            assert_eq!((result.width(), result.height()), (w, h));
        }
        assert!(codec::encode(&raw, &render(1152, 768, true), Strength::Normal).is_err());
        assert!(codec::encode(&raw[..512], &render(384, 256, false), Strength::Normal).is_err());
    }
}
#[test]
fn local_folder_is_shallow_and_does_not_claim_ordinary_sony_previews() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::create_dir(root.join("UHDR")).unwrap();
    fs::write(root.join("UHDR/Previous.JPG"), b"saved").unwrap();
    fs::write(root.join("test.ARW"), signal(true)).unwrap();
    fs::write(root.join("test.JPG"), render(1152, 768, false)).unwrap();
    assert_eq!(folder_sources(root).unwrap().len(), 2);
    assert!(folder_sources(&root.join("UHDR")).is_err());
    assert!(
        sensor::describe(&root.join("test.ARW"), &root.join("test.JPG"))
            .unwrap()
            .contains("ARW2 768×512")
    );
    assert!(!verify::probe(&mut open(&root.join("test.JPG")).unwrap()).unwrap());
}
