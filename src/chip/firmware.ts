/**
 * Loading firmware: ELF (what `avrdude -U flash:w:p.elf:e` flashes) and Intel HEX.
 */
import { ATMEGA1284P } from './atmega1284p';

/** Loader failure with a code the UI can word in any language. */
export class FirmwareError extends Error {
  constructor(
    readonly code: 'unrecognised' | 'elf-format' | 'not-avr' | 'too-large' | 'no-code' | 'hex' | 'wrong-device',
    message: string,
    readonly detail = '',
  ) {
    super(message);
  }
}

export interface Firmware {
  /** Flash image, starting at address 0. */
  flash: Uint8Array;
  /** Device name recorded by avr-gcc in the ELF (e.g. "atmega1284p"), if present. */
  device?: string;
  /** Problems a student should see, such as a program built for another MCU. */
  warnings: string[];
}

/** HEX, older ELF files and v1 programs can omit the target. Only a
 * known mismatch prevents programming. Keep the original label for export. */
export function isCompatibleDevice(device?: string): boolean {
  return !device || device.toLowerCase() === ATMEGA1284P.name.toLowerCase();
}

const EM_AVR = 83;
const PT_LOAD = 1;
const SHT_PROGBITS = 1;
const SHF_ALLOC = 2;
const SHT_STRTAB = 3;
const SHT_NOTE = 7;
const SHT_NOBITS = 8;
const DEVICE_SECTION = '.note.gnu.avr.deviceinfo';
/** avr-gcc maps SRAM here. Initialized data still has a physical load address in flash. */
const AVR_DATA_OFFSET = 0x800000;

function invalidHex(line: number, reason: string): FirmwareError {
  return new FirmwareError('hex', 'HEX line ' + line + ': ' + reason, String(line));
}

function checkElf(valid: boolean): void {
  if (!valid) throw new FirmwareError('elf-format', 'Invalid, incomplete or damaged AVR ELF file.');
}

/** Buffered until the entire file is accepted. Even repeated identical bytes are ambiguous. */
class FlashImage {
  private readonly bytes = new Uint8Array(ATMEGA1284P.flashBytes);
  private readonly written = new Uint8Array(this.bytes.length);
  private end = 0;

  write(address: number, data: Uint8Array, line?: number): void {
    const end = address + data.length;
    if (end > this.bytes.length) {
      if (line !== undefined) throw invalidHex(line, 'address beyond flash');
      throw new FirmwareError('too-large', 'Program does not fit in flash.');
    }
    if (this.written.subarray(address, end).includes(1)) {
      if (line !== undefined) throw invalidHex(line, 'overlapping data');
      throw new FirmwareError('elf-format', 'Overlapping flash segments.');
    }
    this.bytes.set(data, address);
    this.written.fill(1, address, end);
    this.end = Math.max(this.end, end);
  }

  finish(): Uint8Array {
    if (!this.end) throw new FirmwareError('no-code', 'File contains no program code.');
    return this.bytes.slice(0, this.end);
  }
}

function hasElfMagic(bytes: Uint8Array): boolean {
  return bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46;
}

export function loadFirmware(bytes: Uint8Array): Firmware {
  if (hasElfMagic(bytes)) return parseElf(bytes);
  const text = new TextDecoder().decode(bytes);
  if (text.trimStart().startsWith(':')) return parseHex(text);
  throw new FirmwareError('unrecognised', 'Unrecognised file: expected an AVR .elf or Intel .hex file.');
}

export function parseElf(bytes: Uint8Array): Firmware {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  checkElf(bytes.length >= 52 && hasElfMagic(bytes) && bytes[4] === 1 && bytes[5] === 1 && bytes[6] === 1);
  checkElf(dv.getUint16(16, true) === 2 && dv.getUint32(20, true) === 1 && dv.getUint16(40, true) === 52);
  const machine = dv.getUint16(18, true);
  if (machine !== EM_AVR) throw new FirmwareError('not-avr', 'ELF is for machine ' + machine + ', not AVR.');

  const phoff = dv.getUint32(28, true);
  const phentsize = dv.getUint16(42, true);
  const phnum = dv.getUint16(44, true);
  const phend = phoff + phnum * phentsize;
  checkElf(phoff >= 52 && phentsize === 32 && phend <= bytes.length);

  const sections: LoadSection[] = [];
  const device = readSections(bytes, dv, sections);
  const loads: LoadSegment[] = [];
  const image = new FlashImage();
  for (let i = 0; i < phnum; i++) {
    const ph = phoff + i * phentsize;
    if (dv.getUint32(ph, true) !== PT_LOAD) continue;
    const offset = dv.getUint32(ph + 4, true);
    const vaddr = dv.getUint32(ph + 8, true);
    const paddr = dv.getUint32(ph + 12, true);
    const filesz = dv.getUint32(ph + 16, true);
    if (!filesz) continue; // BSS occupies RAM only.
    checkElf(filesz <= dv.getUint32(ph + 20, true) && offset + filesz <= bytes.length);
    loads.push({ offset, vaddr, paddr, size: filesz });
    if (paddr >= AVR_DATA_OFFSET) continue; // EEPROM, fuses, etc. are not flash.
    // The AVR flash payload cannot come from the ELF or program headers.
    checkElf(offset >= 52 && (offset >= phend || offset + filesz <= phoff));
    image.write(paddr, bytes.subarray(offset, offset + filesz));
  }

  if (dv.getUint32(32, true)) checkLoadMap(sections, loads);
  const warnings: string[] = [];
  if (!isCompatibleDevice(device)) {
    warnings.push(`Program compiled for ${device}. Expected ${ATMEGA1284P.name} (check -mmcu=${ATMEGA1284P.name.toLowerCase()}).`);
  }
  return { flash: image.finish(), device, warnings };
}

interface LoadSection { offset: number; vaddr: number; size: number }
interface LoadSegment extends LoadSection { paddr: number }

/** Cross-check both views of the AVR image. An allocated section must fit one
 * file-backed LOAD at the same relative file and virtual address. SRAM .data
 * has a RAM VMA but its initial bytes must still come from flash. */
function checkLoadMap(sections: LoadSection[], loads: LoadSegment[]) {
  const used = new Set<LoadSegment>();
  for (const section of sections) {
    const matches = loads.filter(load => {
      const delta = section.offset - load.offset;
      return delta >= 0 && delta + section.size <= load.size && section.vaddr === load.vaddr + delta;
    });
    checkElf(matches.length === 1);
    const load = matches[0];
    if (section.vaddr < AVR_DATA_OFFSET) checkElf(load.paddr === load.vaddr);
    // avr-gcc reserves 0x810000 and above for EEPROM and other non-flash regions.
    if (section.vaddr < 0x810000) checkElf(load.paddr < AVR_DATA_OFFSET);
    used.add(load);
  }
  for (const load of loads) if (load.paddr < AVR_DATA_OFFSET) checkElf(used.has(load));
}

/** A stripped executable may omit its section table. A declared table must be intact. */
function readSections(bytes: Uint8Array, dv: DataView, sections: LoadSection[]): string | undefined {
  const shoff = dv.getUint32(32, true);
  const shentsize = dv.getUint16(46, true);
  const shnum = dv.getUint16(48, true);
  const shstrndx = dv.getUint16(50, true);
  if (!shoff) {
    checkElf(shnum === 0 && shstrndx === 0 && (shentsize === 0 || shentsize === 40));
    return undefined;
  }
  checkElf(shoff >= 52 && shentsize === 40 && shstrndx < shnum && shoff + shnum * shentsize <= bytes.length);

  let names: Uint8Array = new Uint8Array(1); // SHN_UNDEF permits only unnamed sections.
  if (shstrndx !== 0) {
    const sh = shoff + shstrndx * shentsize;
    const start = dv.getUint32(sh + 16, true);
    const end = start + dv.getUint32(sh + 20, true);
    checkElf(dv.getUint32(sh + 4, true) === SHT_STRTAB && end <= bytes.length);
    names = bytes.subarray(start, end);
    checkElf(names[0] === 0 && names.at(-1) === 0);
  }
  const decoder = new TextDecoder();
  let device: string | undefined;
  for (let i = 0; i < shnum; i++) {
    const sh = shoff + i * shentsize;
    const name = dv.getUint32(sh, true);
    const type = dv.getUint32(sh + 4, true);
    const offset = dv.getUint32(sh + 16, true);
    const size = dv.getUint32(sh + 20, true);
    checkElf(name < names.length);
    if (type !== SHT_NOBITS && type !== 0) checkElf(offset + size <= bytes.length);
    if (type === SHT_PROGBITS && size && (dv.getUint32(sh + 8, true) & SHF_ALLOC)) {
      sections.push({ offset, size, vaddr: dv.getUint32(sh + 12, true) });
    }
    const end = name + DEVICE_SECTION.length;
    const named = names[end] === 0 && decoder.decode(names.subarray(name, end)) === DEVICE_SECTION;
    const avrNote = type === SHT_NOTE && size >= 16 && dv.getUint32(offset + 12, true) === 0x00525641; // AVR\0
    if (!named && !avrNote) continue;
    checkElf(device === undefined && avrNote && (named || shstrndx === 0));
    device = readDeviceNote(bytes.subarray(offset, offset + size));
  }
  return device;
}

function readDeviceNote(note: Uint8Array): string {
  const dv = new DataView(note.buffer, note.byteOffset, note.byteLength);
  const size = dv.getUint32(4, true);
  checkElf(dv.getUint32(0, true) === 4 && dv.getUint32(8, true) === 1 && size >= 32);
  const desc = 16; // ELF note header and "AVR\0"
  const end = desc + size;
  checkElf(end <= note.length && note.length <= Math.ceil(end / 4) * 4);
  // Six memory fields, then a byte-counted offset table, then NUL-terminated strings.
  const tableSize = dv.getUint32(desc + 24, true);
  const strings = desc + 24 + tableSize;
  const name = strings + dv.getUint32(desc + 28, true);
  checkElf(tableSize >= 8 && tableSize % 4 === 0 && name < end && note[strings] === 0 && note[name - 1] === 0);
  const terminator = note.indexOf(0, name);
  checkElf(terminator > name && terminator < end);
  const label = note.subarray(name, terminator);
  checkElf(label.every(byte => byte >= 0x21 && byte <= 0x7e));
  return new TextDecoder().decode(label);
}

export function parseHex(text: string): Firmware {
  const image = new FlashImage();
  let base = 0;
  let eof = false;
  let last = 0;
  const lines = text.split(/\r\n?|\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    last = i + 1;
    if (eof) throw invalidHex(last, 'content after EOF');
    // Count, address, type, 0–255 data bytes, checksum. Validate both digits before parseInt.
    if (line.length < 11 || line.length > 521 || !/^:[0-9A-Fa-f]+$/.test(line)) {
      throw invalidHex(last, 'malformed record');
    }
    const length = parseInt(line.slice(1, 3), 16);
    if (line.length !== 11 + 2 * length) throw invalidHex(last, 'byte count mismatch');
    const raw = new Uint8Array(length + 5);
    for (let j = 0; j < raw.length; j++) raw[j] = parseInt(line.slice(1 + 2 * j, 3 + 2 * j), 16);
    if (raw.reduce((sum, byte) => sum + byte, 0) % 256 !== 0) throw invalidHex(last, 'checksum error');

    const address = raw[1] * 256 + raw[2];
    const type = raw[3];
    if (type === 0) {
      if (!length) throw invalidHex(last, 'empty data record');
      image.write(base + address, raw.subarray(4, 4 + length), last);
      continue;
    }
    if (address !== 0) throw invalidHex(last, 'nonzero control record address');
    switch (type) {
      case 1:
        if (length !== 0) throw invalidHex(last, 'invalid EOF');
        eof = true;
        break;
      case 2:
      case 4:
        if (length !== 2) throw invalidHex(last, 'invalid extended address');
        base = (raw[4] * 256 + raw[5]) * (type === 2 ? 16 : 65536);
        break;
      case 3:
      case 5:
        // Validate the start address record. The AVR starts at its reset vector.
        if (length !== 4) throw invalidHex(last, 'invalid start address');
        break;
      default:
        throw invalidHex(last, 'unknown record type');
    }
  }
  if (!eof) throw invalidHex(last || 1, 'missing EOF');
  return { flash: image.finish(), warnings: [] };
}
