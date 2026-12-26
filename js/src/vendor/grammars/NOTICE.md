# Vendored tree-sitter grammars

These WebAssembly grammars are compiled from exactly the generated parsers the
Rust crate links (`rust/Cargo.lock` crates or `rust/vendor`), so both
runtimes parse with the same grammar revision. They are rebuilt by
`node js/scripts/build-vendored-grammars.mjs` with tree-sitter CLI
0.27.3 and verified against `grammar-lock.json` by
`--check`. Each file is a zero-mtime gzip of the `.wasm` whose SHA-256 is
listed; the parser digest is of the generated `src/parser.c` (after the
listed patch, if any).

The tree-sitter oracles of the languages a native grammar parses are
development files this package does not ship (`js/oracles/grammars` in the
repository).

| File | Source | parser.c SHA-256 | wasm SHA-256 | License |
| --- | --- | --- | --- | --- |
| `bash.wasm.gz` | crate `tree-sitter-bash` 0.25.1 | `5ad30bb1a260c76df5397490b8bd97e272e62ed9c99be36fa53da959d7667e7f` | `f0270796c32f9acfc180e6068d6bef6614b983107b679a247fb63b200c6346e7` | [`bash.LICENSE`](bash.LICENSE) |
| `csharp.wasm.gz` | crate `tree-sitter-c-sharp` 0.25.1 | `03a84fbc6ae52d7a632fca0450e8d3bc309a412c5aa0838fabd0145b7f449b1c` | `79138e4161c1d6dbbb7d386d251b88b4e95ff10e9cc7c2856a0421bed588b5c5` | [`csharp.LICENSE`](csharp.LICENSE) |
| `elixir.wasm.gz` | crate `tree-sitter-elixir` 0.3.5 | `d1c2000b477e873e44e485f55809e3af7e2bfce83fa4d58cfa3a9f83660e7d79` | `33f71c86131d02eab80841e4142005ccaa54bcc06bcc3a7e8dc6a9a8a0ca5e94` | [`elixir.LICENSE`](elixir.LICENSE) |
| `elm.wasm.gz` | crate `tree-sitter-elm` 5.9.4 | `7c993bdabb63c6c6424fc0b433073c9000446a0e3de189d8a2ab93b33636369d` | `30e2708c30704223fa0351428d4e81aef32acd9121a7ea35606ddc9fa45bc319` | [`elm.LICENSE`](elm.LICENSE) |
| `haskell.wasm.gz` | crate `tree-sitter-haskell` 0.24.1 | `a136b31118c6767f3a9fbbb245adc559370eabd914b72b90438395542327a089` | `ea89cb1199b1ca2102e273b27239e795baff17248128a9bcd3c3825ac17d8cc0` | [`haskell.LICENSE`](haskell.LICENSE) |
| `kotlin.wasm.gz` | crate `tree-sitter-kotlin-ng` 1.1.0 | `9ff65161845b9e9c9d62c12e9a4e4b8d8628bdc31c681ec7e6b4bd3bd6444cb3` | `5d44eef5c02b4546f01ddc376ed237294b18604f727b192a832a5ce08a040e8f` | [`kotlin.LICENSE`](kotlin.LICENSE) |
| `markdown.wasm.gz` | crate `tree-sitter-md-025` 0.5.6 (`tree-sitter-markdown`) | `0f51c93b5d79d08bc74088d91a9aafb7e40ad7e2f169164865c01d392277bb07` | `479b27880bce5dc9501d8cfa7f427eb2f5ffcb143ef5863fa02296da02c830e9` | [`markdown.LICENSE`](markdown.LICENSE) |
| `markdown_inline.wasm.gz` | crate `tree-sitter-md-025` 0.5.6 (`tree-sitter-markdown-inline`) | `0c6aaec9097b10118b34601047c3b4d3d565defe48e95d133f714b592795fd2c` | `3e1db657850e83e19e2769157c24eac7b590d8bc869c2753201417c40298b388` | [`markdown_inline.LICENSE`](markdown_inline.LICENSE) |
| `matlab.wasm.gz` | crate `tree-sitter-matlab` 1.3.6 | `185efdb1e5fe09ddcc590c2cab1db340f72d124e6925e1e50d62b95e62d4a08a` | `036bb6e2c79b8e152c3d91d1d0a949522c5363758009f20d1236e98559639386` | [`matlab.LICENSE`](matlab.LICENSE) |
| `ocaml.wasm.gz` | crate `tree-sitter-ocaml` 0.26.0 (`grammars/ocaml`) | `f76cc46f96f9ed152354743539cc642dcb6a67343795dd9d548fc4d0b0ebce74` | `bfa3eef92b9d3cc1117aa486d46ecb06c98a3a28c1747660aaa5851df5e4530c` | [`ocaml.LICENSE`](ocaml.LICENSE) |
| `ocaml_interface.wasm.gz` | crate `tree-sitter-ocaml` 0.26.0 (`grammars/interface`) | `62634bd351247bd2152eb15438f5bea3f0a1ccce4291f318aa86a79d29bf111e` | `3ce03850c36618e3530292372aae9156a45b5a923210a87c285539d7f13b0354` | [`ocaml_interface.LICENSE`](ocaml_interface.LICENSE) |
| `perl.wasm.gz` | crate `ts-parser-perl` 2.1.4 | `817abc2da65a1ae80789763aa4423bb9bb7878e30c58d185fda58312ac370cda` | `2078566bcc44843ae31590552a9011ffb32492931df42a40a96d44d7af18153c` | [`perl.LICENSE`](perl.LICENSE) |
| `php.wasm.gz` | crate `tree-sitter-php` 0.26.0 (`php`) | `d7c13f6f2dbebc9d9b37fb000f63771cb407085f21de67c3ca327d42443e298d` | `28d3f238a9e834a63a6356e249191c812c1bfeb86d1b57e487ce94d1af758c53` | [`php.LICENSE`](php.LICENSE) |
| `ruby.wasm.gz` | crate `tree-sitter-ruby` 0.23.1 | `4ce468358b6f4e25a35c8cf6bc0eaf60665bc22d602f8c939323c2347255cd15` | `2a06cd2fa165a2913f6598b92c9d3d3132ecfbf3fa7ffa8ca93b31efb2bfb58d` | [`ruby.LICENSE`](ruby.LICENSE) |
| `scala.wasm.gz` | crate `tree-sitter-scala` 0.26.15 | `8333dbd5d38c94695c44604a06ec9563fd68ea406f00bd561d77eed9fcf3736c` | `25c4c27e5bf60ccfae0b4dc7a986b3f18de59ebfb809259583f9fb7ca348669d` | [`scala.LICENSE`](scala.LICENSE) |
| `swift.wasm.gz` | crate `tree-sitter-swift` 0.7.4 with [`tree-sitter-swift-wasm.patch`](../../../../js/scripts/grammar-patches/tree-sitter-swift-wasm.patch) | `1d332e60ec28e6b398db36e06bf05414061dfbbd3e981b33ff1edfd5159e3e08` | `5b54286c25842ea5c60a659f4f3276af7419d877f8946ef4b8d26b86849f1708` | [`swift.LICENSE`](swift.LICENSE) |
| `yaml.wasm.gz` | crate `tree-sitter-yaml` 0.7.2 | `8a3baaab33fb63cf9a89f97ec61dbb3ab0d4ef69be9f0f229092c79d129617c9` | `f89cf2a8ccd4f29292e502f1c37efb4f1dead281246605e0a890c697d4db88c7` | [`yaml.LICENSE`](yaml.LICENSE) |

Every grammar is distributed under its upstream license (MIT unless the
linked license file states otherwise).
