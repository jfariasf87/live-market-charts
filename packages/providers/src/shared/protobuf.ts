// Ported from DegenView src/service/net/protobuf.rs (GPL-3.0-only).
// Minimal Protocol Buffers wire-format reader for MEXC's spot WebSocket frames: yields `(field,
// value)` pairs for varints and length-delimited bytes, skipping fixed 32-bit and 64-bit fields
// and stopping cleanly wherever a malformed message breaks.

const MAX_U32 = 0xffff_ffffn;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const utf8Encoder = new TextEncoder();

/** One field's decoded wire value (`protobuf::Value`). */
export type ProtobufValue =
  | { readonly kind: 'varint'; readonly value: bigint }
  | { readonly kind: 'bytes'; readonly value: Uint8Array };

/** Extracts a 64-bit unsigned varint, or `undefined` if the field is bytes or absent. */
export function asVarint(value: ProtobufValue | undefined): bigint | undefined {
  return value?.kind === 'varint' ? value.value : undefined;
}

/** Extracts a varint that fits in a JS safe integer, or `undefined`. */
export function asVarintNumber(value: ProtobufValue | undefined): number | undefined {
  if (value?.kind !== 'varint') return undefined;
  if (value.value > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  return Number(value.value);
}

/** Extracts raw bytes (string, bytes, or nested message), or `undefined`. */
export function asBytes(value: ProtobufValue | undefined): Uint8Array | undefined {
  return value?.kind === 'bytes' ? value.value : undefined;
}

/** Decodes a bytes field as strict UTF-8 (`Value::text`), or `undefined` on invalid UTF-8. */
export function asText(value: ProtobufValue | undefined): string | undefined {
  if (value?.kind !== 'bytes') return undefined;
  try {
    return utf8Decoder.decode(value.value);
  } catch {
    return undefined;
  }
}

/**
 * Iterates the `(fieldNumber, value)` pairs of `message` in wire order (`protobuf::fields`).
 * Fixed 64-bit (wire type 1) and 32-bit (wire type 5) fields are skipped; any malformed or
 * unknown wire type terminates the iteration cleanly.
 */
export function* protobufFields(
  message: Uint8Array,
): IterableIterator<readonly [number, ProtobufValue]> {
  let offset = 0;

  const readVarint = (): bigint | undefined => {
    let value = 0n;
    const limit = Math.min(10, message.length - offset);
    for (let index = 0; index < limit; index += 1) {
      const byte = message[offset + index];
      if (byte === undefined) return undefined;
      value |= BigInt(byte & 0x7f) << BigInt(7 * index);
      if ((byte & 0x80) === 0) {
        offset += index + 1;
        return BigInt.asUintN(64, value);
      }
    }
    return undefined;
  };

  while (offset < message.length) {
    const tag = readVarint();
    if (tag === undefined) return;
    const fieldBig = tag >> 3n;
    if (fieldBig > MAX_U32) return;
    const field = Number(fieldBig);
    const wireType = Number(tag & 7n);

    if (wireType === 0) {
      const value = readVarint();
      if (value === undefined) return;
      yield [field, { kind: 'varint', value }];
    } else if (wireType === 2) {
      const lengthBig = readVarint();
      if (lengthBig === undefined) return;
      if (lengthBig > BigInt(message.length - offset)) return;
      const length = Number(lengthBig);
      const bytes = message.subarray(offset, offset + length);
      offset += length;
      yield [field, { kind: 'bytes', value: bytes }];
    } else if (wireType === 1) {
      if (offset + 8 > message.length) return;
      offset += 8;
    } else if (wireType === 5) {
      if (offset + 4 > message.length) return;
      offset += 4;
    } else {
      return;
    }
  }
}

/** Returns the first field with `number` in `message`, or `undefined` (`protobuf::field`). */
export function protobufField(message: Uint8Array, number: number): ProtobufValue | undefined {
  for (const [found, value] of protobufFields(message)) {
    if (found === number) return value;
  }
  return undefined;
}

function encodeVarintBytes(input: bigint): number[] {
  let value = BigInt.asUintN(64, input);
  const out: number[] = [];
  for (;;) {
    const byte = Number(value & 0x7fn);
    value >>= 7n;
    if (value === 0n) {
      out.push(byte);
      return out;
    }
    out.push(byte | 0x80);
  }
}

/** Encodes a varint field (`protobuf::encode::varint`), for building test frames. */
export function encodeVarint(fieldNumber: number, value: number | bigint): Uint8Array {
  const tag = encodeVarintBytes(BigInt(fieldNumber) << 3n);
  const payload = encodeVarintBytes(typeof value === 'bigint' ? value : BigInt(value));
  return new Uint8Array([...tag, ...payload]);
}

/** Encodes a length-delimited field (`protobuf::encode::nested`), for building test frames. */
export function encodeNested(fieldNumber: number, bytes: Uint8Array): Uint8Array {
  const tag = encodeVarintBytes((BigInt(fieldNumber) << 3n) | 2n);
  const length = encodeVarintBytes(BigInt(bytes.byteLength));
  const out = new Uint8Array(tag.length + length.length + bytes.byteLength);
  out.set(tag, 0);
  out.set(length, tag.length);
  out.set(bytes, tag.length + length.length);
  return out;
}

/** Encodes a UTF-8 string field (`protobuf::encode::text`), for building test frames. */
export function encodeText(fieldNumber: number, text: string): Uint8Array {
  return encodeNested(fieldNumber, utf8Encoder.encode(text));
}

/** Concatenates encoded protobuf fields into one message buffer. */
export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}
