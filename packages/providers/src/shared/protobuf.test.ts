// Ported from DegenView src/service/net/protobuf.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import {
  asBytes,
  asText,
  asVarint,
  asVarintNumber,
  concatBytes,
  encodeNested,
  encodeText,
  encodeVarint,
  protobufField,
  protobufFields,
} from './protobuf.ts';

describe('protobuf (ported from service/net/protobuf.rs)', () => {
  it('reads_strings_varints_and_nested_messages_in_order', () => {
    const inner = concatBytes([encodeText(1, 'Min1'), encodeVarint(2, 1_794_920_160)]);
    const message = concatBytes([
      encodeText(1, 'channel'),
      encodeText(3, 'BTCUSDT'),
      encodeVarint(5, 1_794_920_181_910),
      // A field numbered above 127 takes a two-byte tag, as the kline body (308) does.
      encodeNested(308, inner),
    ]);

    const all = Array.from(protobufFields(message));
    expect(all).toHaveLength(4);
    expect(all[0]?.[0]).toBe(1);
    expect(asText(all[0]?.[1])).toBe('channel');
    expect(asText(protobufField(message, 3))).toBe('BTCUSDT');
    expect(asVarint(protobufField(message, 5))).toBe(1_794_920_181_910n);
    expect(asVarintNumber(protobufField(message, 5))).toBe(1_794_920_181_910);

    const body = asBytes(protobufField(message, 308));
    expect(body).toBeDefined();
    if (body === undefined) return;
    expect(asText(protobufField(body, 1))).toBe('Min1');
    expect(asVarint(protobufField(body, 2))).toBe(1_794_920_160n);
    expect(protobufField(message, 9)).toBeUndefined();
  });

  it('fixed_width_fields_are_stepped_over', () => {
    const message = concatBytes([
      new Uint8Array([0x09, 0, 0, 0, 0, 0, 0, 0, 0]),
      new Uint8Array([0x15, 0, 0, 0, 0]),
      encodeText(2, 'after'),
    ]);
    const all = Array.from(protobufFields(message));
    expect(all).toHaveLength(1);
    expect(all[0]?.[0]).toBe(2);
    expect(asText(all[0]?.[1])).toBe('after');
  });

  it('a_broken_message_ends_the_run_where_it_breaks', () => {
    // A length that runs past the end.
    const truncated = new Uint8Array([0x0a, 0x10, 0x61]);
    expect(Array.from(protobufFields(truncated))).toHaveLength(0);
    // A varint that never ends.
    expect(Array.from(protobufFields(new Uint8Array([0x08, 0x80, 0x80])))).toHaveLength(0);
    // A group, which this reader does not know.
    expect(Array.from(protobufFields(new Uint8Array([0x0b, 0x01])))).toHaveLength(0);
    expect(Array.from(protobufFields(new Uint8Array([])))).toHaveLength(0);
    const good = concatBytes([encodeText(1, 'ok'), new Uint8Array([0x0a, 0x09])]);
    expect(Array.from(protobufFields(good))).toHaveLength(1);
  });

  it('preserves full 64-bit unsigned varints and rejects invalid UTF-8 in asText', () => {
    const huge = 0xffff_ffff_ffff_ffffn;
    const msg = concatBytes([encodeVarint(1, huge), encodeNested(2, new Uint8Array([0xff, 0xfe]))]);
    expect(asVarint(protobufField(msg, 1))).toBe(huge);
    expect(asVarintNumber(protobufField(msg, 1))).toBeUndefined();
    expect(asText(protobufField(msg, 2))).toBeUndefined();
  });
});
