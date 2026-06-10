# wsi-viewer

Electron + React + Vite app for rendering whole-slide microscopy images from **local disk**.

## Supported image formats

| Format | Extensions | Notes |
| --- | --- | --- |
| OME-TIFF | `.ome.tif`, `.ome.tiff` | Multichannel and pyramidal images |
| TIFF | `.tif`, `.tiff` | Plain, tiled, and pyramidal TIFF |
| OME-Zarr | `.ome.zarr`, `.zarr` | Open the local dataset directory |
| PNG | `.png` | Non-pyramidal RGB, up to 4096 x 4096 |
| JPEG | `.jpg`, `.jpeg` | Non-pyramidal RGB, up to 4096 x 4096 |
| Aperio | `.svs` | Read through OpenSlide |
| Leica | `.scn` | Read through OpenSlide |
| Hamamatsu | `.ndpi`, `.vms`, `.vmu` | Read through OpenSlide |
| 3DHISTECH MIRAX | `.mrxs` | Read through OpenSlide |
| Ventana | `.bif` | Read through OpenSlide |
| Zeiss | `.czi` | Read through OpenSlide |
| Sakura | `.svslide` | Read through OpenSlide |
| DICOM WSI | `.dcm` | Read through OpenSlide |
| ARGOS | `.avs` | Read through OpenSlide |

OpenSlide formats are exposed as an RGB pyramid; vendor-specific
multidimensional channels are not preserved. Multi-file formats such as MRXS,
VMS, VMU, and DICOM require their companion files to remain next to the
selected index file.

## Run

```bash
npm install
npm run dev
```
