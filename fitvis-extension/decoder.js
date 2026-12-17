'use strict';

/* =====================================================================
 * FIT binary decoder – ported verbatim from FitVis index.html.
 * Implements the Garmin FIT protocol subset needed for activity files:
 * header, definition messages, data messages and compressed-timestamp headers.
 * ===================================================================== */

const FIT_SEMICIRCLES = 0xFFFFFFFF / 2147483648; // degrees per semicircle unit
const GARMIN_EPOCH_OFFSET = 631065600;           // Garmin epoch (1989-12-31) in Unix seconds

function readUint(u8, offset, bytes, le) {
  let v = 0;
  for (let i = 0; i < bytes; i++) {
    const b = u8[offset + i];
    if (le) v += b * Math.pow(256, i);       // LE: byte 0 is LSB
    else    v = (v << 8) | b;                 // BE: last byte is LSB
  }
  return v >>> 0;
}
function readSint(u8, offset, bytes, le) {
  const raw = readUint(u8, offset, bytes, le);
  const signBit = 1 << (bytes * 8 - 1);
  return (raw & signBit) ? raw - (signBit << 1) - 1 : raw;
}

class FitDecoder {
  constructor(buffer) {
    this.u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    this.fileSize = this.u8.length;
  }

  parse() {
    const u8 = this.u8;
    if (u8.length < 14) throw new Error('Not a FIT file');
    const headerSize = u8[0];
    if (headerSize > u8.length || u8.length < headerSize + 2) throw new Error('Truncated FIT header');

    const result = { session: null, laps: [], records: [], totals: [] };
    // Generic capture of every message in the file so non-activity .fit files
    // (monitoring, settings, schedules, courses, …) are not silently dropped.
    const messages = [];
    let truncated = false;
    const localDefs = new Map();   // local message type number -> definition

    let pos = headerSize;
    while (pos < u8.length) {
      const recHeader = u8[pos];
      pos++;
      // Record header bit layout:
      //   bit 7 set        -> compressed-timestamp message: local type = (b>>5)&0x3, time offset = b&0x1F
      //   bit 6 (0x40)     -> is_definition
      //   bit 5 (0x20)     -> is_developer_data
      //   bits 0-3          -> local message type number
      const isCompressedHeader = (recHeader & 0x80) !== 0;

      if (isCompressedHeader) {
        const localType = (recHeader >> 5) & 0x3;
        const def = localDefs.get(localType);
        if (!def) continue;
        this.decodeDataMessage(u8, pos, def, result, messages);
        pos = this._pos;
        continue;
      }

      const isDefinition = (recHeader & 0x40) !== 0;
      const localType = recHeader & 0x0F;
      const isDeveloperData = (recHeader & 0x20) !== 0;

      if (isDefinition) {
        // Definition content: [reserved(1), arch(1), global_mesg_num(2), num_fields(1), field defs...]
        pos += 2;                                       // reserved + architecture bytes
        const le = true;                                  // FIT files are always little-endian here
        const globalMsgNum = u8[pos] | (u8[pos + 1] << 8); pos += 2;
        const numFields = u8[pos]; pos++;
        this._littleEndian = le;
        const fields = [];
        for (let i = 0; i < numFields; i++) {
          const fieldDefNum = u8[pos]; pos++;
          const size = u8[pos]; pos++;
          const baseType = u8[pos]; pos++;
          const width = this.fieldWidth(fieldDefNum, globalMsgNum, size);
          fields.push({ fieldDefNum, size, baseType, width });
        }
        if (isDeveloperData) {
          const numDev = u8[pos]; pos++;
          for (let i = 0; i < numDev; i++) pos += 3;      // each dev field def is 3 bytes
        }
        localDefs.set(localType, { globalMsgNum, fields });
        continue;
      }

      const def = localDefs.get(localType);
      if (!def) { truncated = true; break; } // malformed record header: stop instead of misreading the rest
      try {
        this.decodeDataMessage(u8, pos, def, result, messages);
      } catch { truncated = true; break; }   // message would run past end of file
      if (this._pos > u8.length) { truncated = true; break; }
      pos = this._pos;
    }

    // Promote a totals message to session when no session(18) exists.
    if (!result.session && result.totals.length) {
      const t = result.totals[0];
      result.session = {
        startTime: t.startTime ?? null,
        timerTime: t.timerTime ?? null,
        elapsedTime: t.elapsedTime ?? null,
        distance: t.distance ?? null,
        avgHr: t.avgHr ?? null,
        maxHr: t.maxHr ?? null,
        calories: t.calories ?? null,
        ascent: t.ascent ?? null,
        avgSpeed: t.avgSpeed ?? null,
        maxSpeed: t.maxSpeed ?? null,
      };
    }

    // Generic view of every decoded message (capped so huge files stay usable).
    result.messages = messages;
    result.messageCount = messages.length;
    if (truncated) result.truncated = true;

    return result;
  }

  fieldWidth(fieldDefNum, globalMsgNum, size) {
    if (size !== 254) return size === 0 ? 1 : size;
    // Composite fields in activity files: position_lat/long are sint32+uint8 = 5 bytes each.
    if (globalMsgNum === 20 && (fieldDefNum === 0 || fieldDefNum === 1)) return 5;
    return 4; // fallback for unknown composite types
  }

  decodeDataMessage(u8, start, def, result, messages) {
    const msg = {};
    let p = start;
    for (const f of def.fields) {
      if (f.size === 254) {
        this.readComposite(u8, p, f, msg);
        p += f.width;
        continue;
      }
      const raw = this.readField(u8, p, f);
      p += f.width;
      if (raw === undefined) continue;
      msg[f.fieldDefNum] = raw;
    }
    // Keep a generic copy of every message so files without record/lap/session
    // messages (monitoring, settings, schedules, courses, …) still show data.
    if (messages && messages.length < 20000) {
      const fields = {};
      for (const [k, v] of Object.entries(msg)) fields[k] = typeof v === 'number' ? v : String(v);
      messages.push({ num: def.globalMsgNum, fields });
    }
    // Field numbers verified against real device files via fitdecode:
    // record(20): 253 timestamp, 5 distance(s100->m), 6 speed(s1000->m/s), 2 altitude(s5->m),
    //              78 enhanced_altitude(s5->m), 3 heart_rate, 4 cadence, 7 power, 13 temperature,
    //              0 position_lat / 1 position_long (sint32 semicircles).
    const globalMsg = def.globalMsgNum;
    if (globalMsg === 20) { // record
      const rec = {};
      rec.timestamp = msg[253] !== undefined ? GARMIN_EPOCH_OFFSET + msg[253] : null;
      rec.distance = msg[5] !== undefined && msg[5] < 0xFFFFFF00 ? msg[5] / 100 : null;
      rec.hr = msg[3] !== undefined && msg[3] < 255 ? msg[3] : null;
      rec.speed = msg[6] !== undefined && msg[6] !== 0xFFFFFFFF ? msg[6] / 1000 : null;
      rec.altitude = msg[2] !== undefined && msg[2] < 0xFFFF ? msg[2] / 5 : null;
      rec.enhancedAltitude = msg[78] !== undefined && msg[78] !== 0xFFFFFFFF ? msg[78] / 5 : null;
      rec.cadence = msg[4] !== undefined && msg[4] < 255 ? msg[4] : null;
      rec.power = msg[7] !== undefined && msg[7] !== 0xFFFF ? msg[7] : null;
      rec.temperature = msg[13] !== undefined && msg[13] !== 0x7F ? msg[13] : null;
      if (msg[0] !== undefined && msg[1] !== undefined) {
        rec.lat = msg[0] * FIT_SEMICIRCLES;
        rec.lon = msg[1] * FIT_SEMICIRCLES;
      }
      result.records.push(rec);
    } else if (globalMsg === 19) { // lap(19) or device totals summary
      result.laps.push({
        timestamp: msg[253] !== undefined ? GARMIN_EPOCH_OFFSET + msg[253] : null,
        startTime: msg[2] !== undefined && msg[2] < 0xFFFFFFFF ? GARMIN_EPOCH_OFFSET + msg[2] : null,
        distance: msg[9] !== undefined && msg[9] < 0xFFFFFF00 ? msg[9] / 100 : null,
        timerTime: msg[8] !== undefined ? msg[8] / 1000 : null,
        avgHr: msg[15] !== undefined && msg[15] < 255 ? msg[15] : null,
        maxHr: msg[16] !== undefined && msg[16] < 255 ? msg[16] : null,
        ascent: msg[21] !== undefined && msg[21] < 0xFFFF ? msg[21] : null,
        calories: msg[11] !== undefined && msg[11] < 0xFFFF ? msg[11] : null,
        avgSpeed: msg[13] !== undefined && msg[13] !== 0xFFFFFFFF ? msg[13] / 1000 : null,
      });
    } else if (globalMsg === 18) { // session
      const ts = msg[2] !== undefined && msg[2] < 0xFFFFFFFF ? GARMIN_EPOCH_OFFSET + msg[2] : null;
      result.session = {
        startTime: ts,
        timerTime: msg[8] !== undefined ? msg[8] / 1000 : null,
        elapsedTime: msg[7] !== undefined ? msg[7] / 1000 : null,
        distance: msg[9] !== undefined && msg[9] < 0xFFFFFF00 ? msg[9] / 100 : null,
        avgHr: msg[16] !== undefined && msg[16] < 255 ? msg[16] : null,
        maxHr: msg[17] !== undefined && msg[17] < 255 ? msg[17] : null,
        calories: msg[11] !== undefined && msg[11] < 0xFFFF ? msg[11] : null,
        ascent: msg[22] !== undefined && msg[22] < 0xFFFF ? msg[22] : null,
        avgSpeed: msg[14] !== undefined && msg[14] !== 0xFFFFFFFF ? msg[14] / 1000 : null,
        maxSpeed: msg[15] !== undefined && msg[15] !== 0xFFFFFFFF ? msg[15] / 1000 : null,
      };
    } else if (globalMsg === 25) { // totals summary
      result.totals.push({
        timestamp: msg[253] !== undefined ? GARMIN_EPOCH_OFFSET + msg[253] : null,
        startTime: msg[2] !== undefined && msg[2] < 0xFFFFFFFF ? GARMIN_EPOCH_OFFSET + msg[2] : null,
        distance: msg[9] !== undefined && msg[9] < 0xFFFFFF00 ? msg[9] / 100 : null,
        timerTime: msg[8] !== undefined ? msg[8] / 1000 : null,
        avgHr: msg[15] !== undefined && msg[15] < 255 ? msg[15] : null,
        maxHr: msg[16] !== undefined && msg[16] < 255 ? msg[16] : null,
        ascent: msg[21] !== undefined && msg[21] < 0xFFFF ? msg[21] : null,
        calories: msg[11] !== undefined && msg[11] < 0xFFFF ? msg[11] : null,
        avgSpeed: msg[13] !== undefined && msg[13] !== 0xFFFFFFFF ? msg[13] / 1000 : null,
      });
    }
    this._pos = p;
  }

  readField(u8, offset, f) {
    const { size, baseType } = f;
    const le = this._littleEndian !== false;
    if (size === 254 || size === 0) return undefined; // composite/variable: handled via width

    const isSigned = (baseType === 0x01 || baseType === 0x83 || baseType === 0x85);
    if (size === 1) {
      if (isSigned) { const v = u8[offset]; return v < 128 ? v : v - 256; }
      return u8[offset];
    }
    if (size <= 4) {
      if (isSigned) { const v = readSint(u8, offset, size, le); return v === -1 ? null : v; }
      return readUint(u8, offset, size, le);
    }
    return undefined;
  }

  readComposite(u8, offset, f, msg) {
    const le = this._littleEndian !== false;
    if ((f.fieldDefNum === 0 || f.fieldDefNum === 1) && f.width >= 4) {
      const semi = readSint(u8, offset, 4, le);
      msg[f.fieldDefNum] = semi === -1 ? undefined : semi;
    }
  }
}

module.exports = { FitDecoder };