import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FirmwareError, loadFirmware, parseElf, parseHex } from '../src/chip/firmware';
import { fwPath } from './helpers';

function record(type: number, address: number, ...data: number[]) {
  const bytes = [data.length, address >>> 8, address & 255, type, ...data];
  bytes.push(-bytes.reduce((a, b) => a + b, 0) & 255);
  return ':' + bytes.map(b => b.toString(16).padStart(2, '0')).join('');
}

const data = record(0, 0, 0xff, 0xcf);
const eof = ':00000001FF';
const hex = (...lines: string[]) => lines.join('\r\n') + '\r\n';

describe('Intel HEX file integrity', () => {
  it('refuses every incomplete record prefix of a real avr-objcopy file', () => {
    const lines = readFileSync(fwPath('led_pd0.hex'), 'utf8').trim().split(/\r?\n/);
    for (let n = 1; n < lines.length; n++) {
      expect(() => parseHex(hex(...lines.slice(0, n)))).toThrow(FirmwareError);
    }
    expect(parseHex(hex(...lines)).flash).toEqual(loadFirmware(readFileSync(fwPath('led_pd0.elf'))).flash);
  });

  it.each([
    ['missing EOF', hex(data), 1],
    ['duplicated EOF', hex(data, eof, eof), 3],
    ['bytes after EOF', hex(data, eof, data), 3],
    ['text after EOF', hex(data, eof, 'trailing text'), 3],
    ['odd nibble', hex(data + '0', eof), 1],
    ['invalid second nibble', hex(':010000000gff', eof), 1],
    ['trailing space', hex(data + ' ', eof), 1],
    ['checksum mismatch', hex(':0100000000fe', eof), 1],
    ['checksum mistaken for data', hex(':040000000102F9', eof), 1],
    ['extra bytes despite correct sum', hex(':010000000102fc', eof), 1],
    ['empty data at a nonzero address', hex(record(0, 10), eof), 1],
    ['unknown record type', hex(data, record(6, 0), eof), 2],
    ['EOF address', hex(data, record(1, 1)), 2],
    ['EOF payload', hex(data, record(1, 0, 0)), 2],
    ['wrong segment length', hex(data, record(2, 0, 1), eof), 2],
    ['wrong linear address length', hex(data, record(4, 0, 0, 0, 0), eof), 2],
    ['wrong start segment length', hex(data, record(3, 0, 1, 2), eof), 2],
    ['wrong start linear length', hex(data, record(5, 0), eof), 2],
    ['nonzero base record address', hex(data, record(4, 1, 0, 1), eof), 2],
    ['nonzero start record address', hex(data, record(5, 1, 0, 0, 0, 0), eof), 2],
    ['same bytes twice', hex(data, data, eof), 2],
    ['different bytes at same address', hex(data, record(0, 0, 2), eof), 2],
    ['overlap in reverse order', hex(record(0, 1, 0), data, eof), 2],
    ['overlap via two address modes', hex(record(2, 0, 0x10, 0), data, record(4, 0, 0, 1), data, eof), 4],
    ['address above signed 32-bit range', hex(record(4, 0, 0x80, 0), data, eof), 2],
    ['past end of flash', hex(record(4, 0, 0, 1), record(0, 0xffff, 1, 2), eof), 2],
  ] as const)('rejects %s at the offending line', (_, text, line) => {
    expect(() => loadFirmware(new TextEncoder().encode(text))).toThrow(expect.objectContaining({
      code: 'hex', detail: String(line),
    }));
  });

  it('rejects an EOF-only file', () => {
    expect(() => parseHex(eof)).toThrow(expect.objectContaining({ code: 'no-code' }));
  });

  it('accepts a maximum-length record, empty lines and a final EOF without a newline', () => {
    const bytes = Uint8Array.from({ length: 255 }, (_, i) => i);
    for (const newline of ['\n', '\r\n', '\r']) {
      expect(parseHex(['', record(0, 0, ...bytes), '', eof].join(newline)).flash).toEqual(bytes);
    }
  });

  it.each([3, 5])('accepts sparse, unordered data up to the last byte and valid start record %i', type => {
    const text = hex(record(4, 0, 0, 1), record(0, 0xffff, 0xaa), record(2, 0, 0, 1),
      data, record(0, 2, 0xbb), record(4, 0, 0, 0), data, record(type, 0, 0, 0, 0, 0), eof);
    const image = loadFirmware(new TextEncoder().encode('\uFEFF' + text));
    expect(image.device).toBeUndefined();
    expect(image.flash.length).toBe(0x20000);
    expect(image.flash.slice(0, 3)).toEqual(Uint8Array.of(255, 207, 0));
    expect(image.flash.slice(16, 19)).toEqual(Uint8Array.of(255, 207, 187));
    expect(image.flash.at(-1)).toBe(0xaa);
  });
});

const elf = (name = 'led_pd0') => new Uint8Array(readFileSync(fwPath(name + '.elf')));
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

describe('AVR ELF structure and target metadata', () => {
  it.each(['led_pd0', 'lcd_probe'])('matches avr-objcopy and rejects shortened or missing LOADs in %s', name => {
    const bytes = elf(name);
    const dv = view(bytes);
    expect(loadFirmware(bytes).flash).toEqual(loadFirmware(new Uint8Array(readFileSync(fwPath(name + '.hex')))).flash);
    const ph = dv.getUint32(28, true);
    for (let i = 0; i < dv.getUint16(44, true); i++) {
      const start = ph + i * 32;
      const size = dv.getUint32(start + 16, true);
      if (!size || dv.getUint32(start, true) !== 1) continue;
      for (const [field, value] of [[16, size - 1], [16, 0], [0, 0], [8, 1], [12, 0x810000]]) {
        const bad = bytes.slice();
        view(bad).setUint32(start + field, value, true);
        expect(() => parseElf(bad)).toThrow(expect.objectContaining({ code: 'elf-format' }));
      }
    }
  });

  it('loads the same flash after avr-objcopy removes only the target note', () => {
    const original = loadFirmware(elf());
    expect(original.device).toBe('atmega1284p');
    expect(loadFirmware(elf('led_no_device'))).toEqual({ flash: original.flash, device: undefined, warnings: [] });
  });

  it('supports a stripped executable with no section table or target label', () => {
    const bytes = elf();
    const dv = view(bytes);
    const image = loadFirmware(bytes);
    const ph = dv.getUint32(28, true);
    const end = dv.getUint32(ph + 4, true) + dv.getUint32(ph + 16, true);
    dv.setUint32(32, 0, true);
    bytes.fill(0, 46, 52);
    expect(parseElf(bytes.subarray(0, end))).toEqual({ flash: image.flash, device: undefined, warnings: [] });
  });

  it('checks headers, complete tables, load ranges and segment sizes', () => {
    const bytes = elf('lcd_probe');
    const dv = view(bytes);
    const ph = dv.getUint32(28, true), sh = dv.getUint32(32, true);
    const second = ph + dv.getUint16(42, true);
    expect(dv.getUint32(second + 16, true)).toBeGreaterThan(0);
    for (const [at, value, size] of [
      [0, 0, 4], [6, 0, 1], [16, 1, 2], [20, 0, 4], [40, 0, 2],
      [28, 4, 4], [42, 0, 2], [44, 0xffff, 2], [32, 0, 4], [46, 1, 2], [48, 0, 2], [50, 0xffff, 2],
      [ph + 4, 0, 4], [ph + 4, ph, 4], [ph + 4, bytes.length, 4], [ph + 20, 1, 4], [second + 12, 1, 4],
      [sh + 40, 0xffffffff, 4], [sh + 40 + 16, bytes.length, 4],
    ]) {
      const bad = bytes.slice();
      if (size === 4) view(bad).setUint32(at, value, true);
      else if (size === 2) view(bad).setUint16(at, value, true);
      else bad[at] = value;
      expect(() => parseElf(bad), 'offset ' + at).toThrow(FirmwareError);
    }
    expect(() => parseElf(bytes.subarray(0, 6))).toThrow(FirmwareError);
  });

  it('never downgrades a broken AVR device note to an unknown target', () => {
    const bytes = elf('wrong_mcu');
    const dv = view(bytes);
    const sh = dv.getUint32(32, true), stride = dv.getUint16(46, true);
    const note = Array.from({ length: dv.getUint16(48, true) }, (_, i) => sh + stride * i)
      .find(entry => dv.getUint32(entry + 4, true) === 7)!;
    const offset = dv.getUint32(note + 16, true);
    const desc = offset + 16; // ELF note header and "AVR\0"
    expect(loadFirmware(bytes).device).toBe('atmega328p');
    for (const [at, value] of [
      [note, 0], [note + 16, bytes.length], [note + 20, 12], [note + 4, 1],
      [offset, 1], [offset + 4, 0xffff], [offset + 8, 0], [offset + 12, 0],
      [desc + 24, 4], [desc + 28, 0xffffffff], [desc + 28, 0], [desc + 28, 2],
    ]) {
      const bad = bytes.slice();
      view(bad).setUint32(at, value, true);
      expect(() => loadFirmware(bad), 'offset ' + at).toThrow(expect.objectContaining({ code: 'elf-format' }));
    }
    bytes.fill(65, desc + 33, desc + dv.getUint32(offset + 4, true));
    expect(() => loadFirmware(bytes)).toThrow(FirmwareError); // no terminator inside the descriptor
  });
});
