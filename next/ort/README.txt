onnxruntime-web 1.20.1 (MIT licence, Microsoft): ort.wasm.min.mjs, ort-wasm-simd-threaded.mjs, ort-wasm-simd-threaded.wasm.
u2netp.onnx: U2-Net (small version) by Xuebin Qin et al., Apache License 2.0, as packaged by the rembg project
(https://github.com/danielgatis/rembg releases, v0.0.0/u2netp.onnx).
Used by cutout-u2.mjs to find a bottle's neck and cap. Runs on the phone; nothing is sent anywhere.

ocr-det.onnx and ocr-rec.onnx: PP-OCRv3 text detection and text recognition by PaddleOCR (Apache License 2.0),
from the RapidOCR package rapidocr_onnxruntime 1.2.3 (Apache License 2.0). Changed for Maltmates: the detection
weights are stored as 8-bit numbers; the recognition model keeps only Latin letters, digits and signs, with its
weights stored as 16-bit numbers. Used by ocr.mjs to read bottle labels in quick scan. Runs on the phone.
