[← Nodal](../README.md) &nbsp; / &nbsp; Developer reference

# The .nodal file

A single file contains a JSON manifest and binary assets. The manifest describes the board, including its cards, edges, viewport, grid and tags. Asset IDs associate image cards with the artwork stored after the manifest. External URLs stay as links.

All integers are unsigned and little-endian. String lengths count UTF-8 bytes. The current format version is 0.1.

| Field | Encoding | Contents |
| --- | --- | --- |
| Header | 8 bytes | `4E 4F 44 41 4C 00 01 00`. The five letters `NODAL`, then major, minor and flags. |
| Manifest | `u32` length + bytes | UTF-8 JSON representing a `NodalDocument` |
| Asset count | `u32` | Number of asset records to read |
| Asset records | Repeated | See below |
| Checksum | `u32` | IEEE CRC32 of every byte before this field |

Each asset record contains three consecutive length-prefixed values, in order.

| Field | Length prefix | Data |
| --- | --- | --- |
| ID | `u32` | UTF-8 asset identifier |
| MIME type | `u32` | UTF-8 string such as `image/png` |
| Payload | `u64` | Raw bytes of the asset |

The Rust decoder limits a manifest to 64 MiB, a file to 10,000 assets and each asset to 256 MiB. Validate the header and checksum before decoding. Check each length against the remaining payload before allocating or slicing.

## Implementations

- [Rust codec and tests](../src-tauri/src/nodal_format.rs) handle encoding, validation and desktop saves.
- [Browser codec](../src/lib/ipc.ts) handles the same format in the IndexedDB preview.
- [TypeScript document types](../src/types/nodal.ts) define the card payloads and graph.
- [Sky Islands](../examples/Sky%20Islands.nodal) exercises six cards, six edges and two embedded images.

When changing the format, open the same sample with both readers. Save a copy from each, then check that the other reader preserves the board and the image contents.
