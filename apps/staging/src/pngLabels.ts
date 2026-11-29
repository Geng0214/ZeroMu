const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const firstChunkEnd = 33;
const textPrefix = encoder.encode("AIGC\0\0\0\0\0");
const maximumLabelSize = 1024;

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function hasPngHeader(bytes: Uint8Array) {
  return bytes.length >= firstChunkEnd && signature.every((byte, index) => bytes[index] === byte) &&
    bytes[8] === 0 && bytes[9] === 0 && bytes[10] === 0 && bytes[11] === 13 &&
    bytes[12] === 73 && bytes[13] === 72 && bytes[14] === 68 && bytes[15] === 82;
}

export async function labelPng(png: Blob, id: string) {
  const header = await png.slice(0, firstChunkEnd).arrayBuffer();
  if (!hasPngHeader(new Uint8Array(header))) throw new Error("无法写入 PNG 标识");
  const value = encoder.encode(JSON.stringify({ AIGC: {
    Label: "1", ContentProducer: "ZeroMu", ProduceID: id, ReservedCode1: "",
    ContentPropagator: "ZeroMu", PropagateID: id, ReservedCode2: "",
  } }));
  const length = textPrefix.length + value.length;
  const chunk = new Uint8Array(12 + length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, length);
  chunk.set(encoder.encode("iTXt"), 4);
  chunk.set(textPrefix, 8);
  chunk.set(value, 8 + textPrefix.length);
  view.setUint32(8 + length, crc32(chunk.subarray(4, 8 + length)));
  return new Blob([header, chunk, png.slice(firstChunkEnd)], { type: "image/png" });
}

export function carriesGeneratedPngLabel(bytes: Uint8Array) {
  if (!hasPngHeader(bytes)) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // ACT: 只识别 IDAT 前的小型未压缩 AIGC 文本块，无需展开任意上传的压缩元数据。
  for (let offset = firstChunkEnd; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    const data = offset + 8;
    const end = data + length;
    if (end + 4 > bytes.length) return false;
    const type = view.getUint32(offset + 4);
    if (type === 0x49444154 || type === 0x49454e44) return false;
    if (type === 0x69545874 && length > textPrefix.length && length <= maximumLabelSize &&
      textPrefix.every((byte, index) => bytes[data + index] === byte) && crc32(bytes.subarray(offset + 4, end)) === view.getUint32(end)) {
      try {
        const value = JSON.parse(decoder.decode(bytes.subarray(data + textPrefix.length, end)));
        if (value?.AIGC?.Label === "1") return true;
      } catch {
        // 同一文件可能有多个文本块，继续检查。
      }
    }
    offset = end + 4;
  }
  return false;
}
