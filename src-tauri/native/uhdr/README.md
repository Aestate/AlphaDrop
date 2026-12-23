# AlphaDrop Ultra HDR codec

The C codec is adapted from the local desktop variant of the [Sony A7R V Ultra HDR engine](https://github.com/ArakiW/a7r5-ultrahdr/tree/0f0d4c6cbf9c9f1dc3a96ca8d6ee49059ac4a1a8). See [LICENSE](LICENSE) for the upstream MIT notice. The executable includes the notice and accepts `--uhdr-license`.

The memory adapter accepts bounded ARW and JPEG byte arrays. A separate low-priority process runs the codec. The Rust host controls file access, matching, job recovery, readback, decoding and publication. This directory contains no camera deployment tools or sample photos.

The opt-in tests in `src/app/hdr/tests.rs` need local originals for the real-pair and mixed-batch cases. The standard Rust suite uses temporary synthetic fixtures. The desktop test `scripts/test-hdr-desktop.mjs` copies inputs to a temporary simulated card and checks the original hashes after cleanup.
