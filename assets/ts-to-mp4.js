/**
 * Pure Browser Lossless MPEG-TS -> Standard Non-Fragmented ISO-BMFF MP4 Remuxer
 *
 * Produces a 100% spec-compliant standalone .mp4 (ftyp + mdat + moov) with:
 * - Exact mvhd / tkhd / mdhd durations (no fMP4 duration=0 / half-duration bugs)
 * - Full B-frame support via signed ctts (version 1) composition offsets
 * - Accurate stss keyframe seek table for instant seeking
 * - Guaranteed Video (avc1/avcC) + Audio (mp4a/esds) tracks discovered via PAT/PMT
 * - Seamless #EXT-X-DISCONTINUITY & PTS wrap-around timeline stitching
 * - 64-bit mdat & co64 chunk offsets (supports >4GB 4K movies)
 * - Streaming-friendly: writes sample payloads directly to sink as segments arrive
 */
(function (global) {
    'use strict';

    const VIDEO_TIMESCALE = 90000;
    const PTS_MODULO = 8589934592; // 2^33
    const AAC_SAMPLE_RATES = [
        96000, 88200, 64000, 48000, 44100, 32000,
        24000, 22050, 16000, 12000, 11025, 8000, 7350
    ];

    /* ------------------------------------------------------------------
     * BINARY & ISO-BMFF BOX HELPERS
     * ------------------------------------------------------------------ */

    function u32be(v) {
        return new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
    }

    function u64be(num) {
        const hi = Math.floor(num / 4294967296);
        const lo = num >>> 0;
        return new Uint8Array([
            (hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff,
            (lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff
        ]);
    }

    function concatBytes(arrays) {
        let total = 0;
        for (let i = 0; i < arrays.length; i++) total += arrays[i].byteLength;
        const out = new Uint8Array(total);
        let offset = 0;
        for (let i = 0; i < arrays.length; i++) {
            out.set(arrays[i], offset);
            offset += arrays[i].byteLength;
        }
        return out;
    }

    function box(type, ...payloads) {
        let bodySize = 0;
        for (let i = 0; i < payloads.length; i++) bodySize += payloads[i].byteLength;
        const size = 8 + bodySize;
        const out = new Uint8Array(size);
        out[0] = (size >>> 24) & 0xff;
        out[1] = (size >>> 16) & 0xff;
        out[2] = (size >>> 8) & 0xff;
        out[3] = size & 0xff;
        out[4] = type.charCodeAt(0);
        out[5] = type.charCodeAt(1);
        out[6] = type.charCodeAt(2);
        out[7] = type.charCodeAt(3);
        let pos = 8;
        for (let i = 0; i < payloads.length; i++) {
            out.set(payloads[i], pos);
            pos += payloads[i].byteLength;
        }
        return out;
    }

    function fullBox(type, version, flags, ...payloads) {
        const hdr = new Uint8Array([
            version & 0xff,
            (flags >>> 16) & 0xff,
            (flags >>> 8) & 0xff,
            flags & 0xff
        ]);
        return box(type, hdr, ...payloads);
    }

    /* ------------------------------------------------------------------
     * H.264 SPS EXP-GOLOMB PARSER (ACCURATE WIDTH & HEIGHT FOR avc1/tkhd)
     * ------------------------------------------------------------------ */

    function removeEmulationPrevention(nalu) {
        const out = new Uint8Array(nalu.length);
        let j = 0;
        let zeros = 0;
        for (let i = 0; i < nalu.length; i++) {
            const b = nalu[i];
            if (zeros === 2 && b === 0x03) {
                zeros = 0;
                continue;
            }
            out[j++] = b;
            zeros = (b === 0) ? (zeros + 1) : 0;
        }
        return out.subarray(0, j);
    }

    function parseH264Sps(spsNalu) {
        const result = {
            profileIdc: spsNalu.length > 1 ? spsNalu[1] : 0x64,
            profileCompat: spsNalu.length > 2 ? spsNalu[2] : 0x00,
            levelIdc: spsNalu.length > 3 ? spsNalu[3] : 0x28,
            width: 1920,
            height: 1080
        };
        try {
            const rbsp = removeEmulationPrevention(spsNalu.subarray(1));
            let bitPos = 0;
            const totalBits = rbsp.length * 8;

            const readBits = (n) => {
                let val = 0;
                for (let i = 0; i < n && bitPos < totalBits; i++) {
                    const byteIdx = bitPos >>> 3;
                    const bitIdx = 7 - (bitPos & 7);
                    val = (val << 1) | ((rbsp[byteIdx] >>> bitIdx) & 1);
                    bitPos++;
                }
                return val;
            };

            const readUE = () => {
                let zeros = 0;
                while (bitPos < totalBits && readBits(1) === 0) zeros++;
                if (zeros === 0) return 0;
                return ((1 << zeros) - 1) + readBits(zeros);
            };

            const readSE = () => {
                const ue = readUE();
                return (ue & 1) ? ((ue + 1) >>> 1) : -(ue >>> 1);
            };

            const profileIdc = readBits(8);
            readBits(8); // constraint_set_flags
            readBits(8); // level_idc
            readUE();    // seq_parameter_set_id

            let chromaFormatIdc = 1;
            const highProfiles = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]);
            if (highProfiles.has(profileIdc)) {
                chromaFormatIdc = readUE();
                if (chromaFormatIdc === 3) readBits(1); // separate_colour_plane_flag
                readUE(); // bit_depth_luma_minus8
                readUE(); // bit_depth_chroma_minus8
                readBits(1); // qpprime_y_zero_transform_bypass_flag
                const seqScalingMatrixPresent = readBits(1);
                if (seqScalingMatrixPresent) {
                    const count = chromaFormatIdc !== 3 ? 8 : 12;
                    for (let i = 0; i < count; i++) {
                        if (readBits(1)) {
                            const size = i < 6 ? 16 : 64;
                            let lastScale = 8, nextScale = 8;
                            for (let j = 0; j < size; j++) {
                                if (nextScale !== 0) {
                                    const delta = readSE();
                                    nextScale = (lastScale + delta + 256) % 256;
                                }
                                lastScale = nextScale === 0 ? lastScale : nextScale;
                            }
                        }
                    }
                }
            }

            readUE(); // log2_max_frame_num_minus4
            const picOrderCntType = readUE();
            if (picOrderCntType === 0) {
                readUE();
            } else if (picOrderCntType === 1) {
                readBits(1);
                readSE();
                readSE();
                const numRef = readUE();
                for (let i = 0; i < numRef; i++) readSE();
            }
            readUE(); // max_num_ref_frames
            readBits(1); // gaps_in_frame_num_value_allowed_flag

            const picWidthInMbsMinus1 = readUE();
            const picHeightInMapUnitsMinus1 = readUE();
            const frameMbsOnlyFlag = readBits(1);
            if (!frameMbsOnlyFlag) readBits(1);
            readBits(1); // direct_8x8_inference_flag

            let cropLeft = 0, cropRight = 0, cropTop = 0, cropBottom = 0;
            if (readBits(1)) {
                cropLeft = readUE();
                cropRight = readUE();
                cropTop = readUE();
                cropBottom = readUE();
            }

            const cropUnitX = chromaFormatIdc === 0 ? 1 : (chromaFormatIdc === 3 ? 1 : 2);
            const cropUnitY = (chromaFormatIdc === 0 ? 1 : (chromaFormatIdc === 1 ? 2 : 1)) * (2 - frameMbsOnlyFlag);

            const w = (picWidthInMbsMinus1 + 1) * 16 - (cropLeft + cropRight) * cropUnitX;
            const h = (2 - frameMbsOnlyFlag) * (picHeightInMapUnitsMinus1 + 1) * 16 - (cropTop + cropBottom) * cropUnitY;
            if (w >= 64 && w <= 7680 && h >= 64 && h <= 4320) {
                result.width = w;
                result.height = h;
            }
        } catch (_) {}
        return result;
    }

    /* ------------------------------------------------------------------
     * ANNEX-B NALU SPLITTER
     * ------------------------------------------------------------------ */

    function splitAnnexBNalus(data) {
        const nalus = [];
        const len = data.length;
        let i = 0;
        let start = -1;

        while (i < len - 2) {
            if (data[i] === 0 && data[i + 1] === 0) {
                let scLen = 0;
                if (data[i + 2] === 1) {
                    scLen = 3;
                } else if (i + 3 < len && data[i + 2] === 0 && data[i + 3] === 1) {
                    scLen = 4;
                }
                if (scLen > 0) {
                    if (start !== -1 && i > start) {
                        nalus.push(data.subarray(start, i));
                    }
                    i += scLen;
                    start = i;
                    continue;
                }
            }
            i++;
        }
        if (start !== -1 && start < len) {
            nalus.push(data.subarray(start, len));
        }
        return nalus;
    }

    /* ------------------------------------------------------------------
     * MPEG-TS SYNC ALIGNMENT & PES TIMESTAMP PARSER
     * ------------------------------------------------------------------ */

    function alignTsSegment(bytes) {
        if (!bytes || bytes.length < 188) return new Uint8Array(0);
        let offset = -1;
        if (bytes[0] === 0x47 && (bytes.length < 376 || bytes[188] === 0x47)) {
            offset = 0;
        } else {
            const limit = Math.min(bytes.length - 188, 32768);
            for (let i = 0; i <= limit; i++) {
                if (bytes[i] === 0x47 && bytes[i + 188] === 0x47) {
                    if (i + 376 >= bytes.length || bytes[i + 376] === 0x47) {
                        offset = i;
                        break;
                    }
                }
            }
        }
        if (offset < 0) return new Uint8Array(0);
        const usableLen = Math.floor((bytes.length - offset) / 188) * 188;
        if (usableLen <= 0) return new Uint8Array(0);
        return bytes.subarray(offset, offset + usableLen);
    }

    function parsePesTimestamp(buf, pos) {
        // 33-bit PTS/DTS stored across 5 bytes (in 90 kHz ticks)
        const b0 = buf[pos];
        const b1 = buf[pos + 1];
        const b2 = buf[pos + 2];
        const b3 = buf[pos + 3];
        const b4 = buf[pos + 4];
        const hi = (b0 & 0x0e) * 536870912; // bit 32..30 << 29
        const lo = ((b1 << 22) | ((b2 & 0xfe) << 14) | (b3 << 7) | (b4 >>> 1)) >>> 0;
        return hi + lo;
    }

    /* ------------------------------------------------------------------
     * SUBTITLE PARSER (WEBVTT / SRT -> TIMED TEXT CUES) & ISO-639 PACKER
     * ------------------------------------------------------------------ */

    function parseSubtitleTimestampMs(str) {
        if (!str) return -1;
        const clean = str.trim().replace(',', '.');
        const parts = clean.split(':');
        let hours = 0, minutes = 0, seconds = 0;
        if (parts.length === 3) {
            hours = parseInt(parts[0], 10);
            minutes = parseInt(parts[1], 10);
            seconds = parseFloat(parts[2]);
        } else if (parts.length === 2) {
            minutes = parseInt(parts[0], 10);
            seconds = parseFloat(parts[1]);
        } else {
            return -1;
        }
        if (!isFinite(hours) || !isFinite(minutes) || !isFinite(seconds)) return -1;
        return Math.max(0, Math.round(((hours * 3600) + (minutes * 60) + seconds) * 1000));
    }

    function decodeSubEntities(text) {
        return text
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;|&apos;/g, "'")
            .replace(/&nbsp;/g, ' ');
    }

    function parseSubtitleTextToCues(rawText) {
        if (!rawText || typeof rawText !== 'string') return [];
        const normalized = rawText
            .replace(/^\uFEFF/, '')
            .replace(/\r\n/g, '\n')
            .replace(/\r/g, '\n');

        const blocks = normalized.split(/\n{2,}/);
        const rawCues = [];

        for (let i = 0; i < blocks.length; i++) {
            const lines = blocks[i].split('\n').map(l => l.trimEnd()).filter(l => l.trim() !== '');
            if (lines.length === 0) continue;
            const firstTrim = lines[0].trim();
            if (/^(WEBVTT|NOTE|STYLE|REGION)\b/i.test(firstTrim)) continue;

            const timeIdx = lines.findIndex(l => l.includes('-->'));
            if (timeIdx === -1) continue;

            const timeParts = lines[timeIdx].split('-->');
            if (timeParts.length < 2) continue;

            const startMs = parseSubtitleTimestampMs(timeParts[0].trim().split(/\s+/)[0]);
            const endMs = parseSubtitleTimestampMs(timeParts[1].trim().split(/\s+/)[0]);
            if (startMs < 0 || endMs <= startMs) continue;

            const textLines = lines.slice(timeIdx + 1)
                .map(l => decodeSubEntities(l.replace(/<[^>]+>/g, '').replace(/\{\\[^}]+\}/g, '')).trim())
                .filter(Boolean);
            const text = textLines.join('\n').trim();
            if (!text) continue;

            rawCues.push({ startMs, endMs, text });
        }

        if (rawCues.length === 0) return [];
        rawCues.sort((a, b) => (a.startMs - b.startMs) || (a.endMs - b.endMs));

        // Ensure strictly non-overlapping sequential cues required by MP4 tx3g stts
        const clean = [];
        for (let i = 0; i < rawCues.length; i++) {
            const cue = rawCues[i];
            if (clean.length > 0) {
                const prev = clean[clean.length - 1];
                if (cue.startMs < prev.endMs) {
                    if (cue.startMs <= prev.startMs) {
                        // Simultaneous cue: merge text into previous cue if distinct
                        if (!prev.text.includes(cue.text)) {
                            prev.text = `${prev.text}\n${cue.text}`;
                        }
                        if (cue.endMs > prev.endMs) prev.endMs = cue.endMs;
                        continue;
                    }
                    prev.endMs = cue.startMs;
                }
            }
            if (cue.endMs > cue.startMs) {
                clean.push({ startMs: cue.startMs, endMs: cue.endMs, text: cue.text });
            }
        }
        return clean.filter(c => c.endMs > c.startMs);
    }

    function iso639LangToPack(lang) {
        const map = {
            en: 'eng', english: 'eng',
            hi: 'hin', hindi: 'hin',
            ja: 'jpn', jp: 'jpn', japanese: 'jpn',
            es: 'spa', spanish: 'spa',
            fr: 'fra', french: 'fra',
            de: 'deu', german: 'deu',
            ko: 'kor', korean: 'kor',
            zh: 'zho', cn: 'zho', chinese: 'zho',
            ar: 'ara', arabic: 'ara',
            pt: 'por', portuguese: 'por',
            ru: 'rus', russian: 'rus',
            it: 'ita', italian: 'ita',
            tr: 'tur', turkish: 'tur',
            ta: 'tam', tamil: 'tam',
            te: 'tel', telugu: 'tel',
            ml: 'mal', malayalam: 'mal',
            id: 'ind', indonesian: 'ind',
            vi: 'vie', vietnamese: 'vie',
            th: 'tha', thai: 'tha',
            nl: 'nld', dutch: 'nld',
            pl: 'pol', polish: 'pol'
        };
        const raw = String(lang || '').toLowerCase().trim().split(/[-_\s]/)[0];
        let code = map[raw] || (raw.length === 3 && /^[a-z]{3}$/.test(raw) ? raw : 'und');
        const c0 = code.charCodeAt(0) - 0x60;
        const c1 = code.charCodeAt(1) - 0x60;
        const c2 = code.charCodeAt(2) - 0x60;
        return ((c0 & 0x1f) << 10) | ((c1 & 0x1f) << 5) | (c2 & 0x1f);
    }

    function utf8Encode(str) {
        if (typeof TextEncoder !== 'undefined') {
            return new TextEncoder().encode(str);
        }
        const utf8 = unescape(encodeURIComponent(str));
        const out = new Uint8Array(utf8.length);
        for (let i = 0; i < utf8.length; i++) out[i] = utf8.charCodeAt(i);
        return out;
    }

    /* ------------------------------------------------------------------
     * MPEG-TS DEMUXER + STANDARD ISO-BMFF MP4 REMUXER CLASS
     * ------------------------------------------------------------------ */

    class LosslessTsToMp4Muxer {
        constructor(options = {}) {
            this.onWriteChunk = options.onWriteChunk || null; // async (Uint8Array) => void
            this.onPatchMdatSize = options.onPatchMdatSize || null; // async (offset, Uint8Array) => void

            // Streaming file state
            this.started = false;
            this.ftypSize = 0;
            this.mdatHeaderOffset = 0;
            this.mdatPayloadBytes = 0;
            this.currentFileOffset = 0;
            this.chunksBuffer = this.onWriteChunk ? null : [];
            this.mdatHeaderChunkIndex = -1;

            // 2 MB write-slab buffer: collapses ~160,000 tiny frame writes into ~50-100 clean slabs
            // (eliminates per-frame async/disk overhead AND prevents browser Blob assembly stalls)
            this.SLAB_SIZE = 2 * 1024 * 1024;
            this._slab = new Uint8Array(this.SLAB_SIZE);
            this._slabUsed = 0;

            // MPEG-TS PAT/PMT discovery
            this.pmtPid = -1;
            this.videoPid = -1;
            this.audioPid = -1;
            this.videoStreamType = 0; // 0x1B = H.264, 0x24 = HEVC
            this.audioStreamType = 0; // 0x0F = AAC ADTS
            this.unsupportedCodec = null;

            // H.264 codec config
            this.sps = null;
            this.pps = null;
            this.spsMeta = { profileIdc: 0x64, profileCompat: 0x00, levelIdc: 0x28, width: 1920, height: 1080 };

            // AAC codec config
            this.aacObjectType = 2; // AAC-LC
            this.aacSampleRateIdx = 4; // 44100
            this.aacSampleRate = 44100;
            this.aacChannels = 2;
            this.hasAudioConfig = false;

            // Track sample tables (only ~32 bytes per sample in memory)
            this.videoSamples = []; // { offset, size, dts, pts, isKey }
            this.audioSamples = []; // { offset, size, dts }
            this.subtitleCues = []; // { startMs, endMs, text }
            this.subtitleLang = 'eng';
            this.subtitleName = 'Subtitles';
            this.subtitleSamples = []; // { offset, size, durationMs }

            // Continuous timeline stitching (handles non-zero start, PTS wrap, #EXT-X-DISCONTINUITY)
            this.timelineInitialized = false;
            this.rawBaseOffset = 0;
            this.lastRawVideoDts = null;
            this.lastRawAudioDts = null;
            this.videoTimeShift = 0;
            this.audioTimeShift = 0;
            this.lastVideoNormDts = -1;
            this.lastAudioNormDts = -1;
            this.avgVideoFrameTicks = 3750; // ~24fps default until measured
        }

        /**
         * Attach parsed subtitle cues to be muxed directly inside the MP4 as a native tx3g (mov_text) track.
         * Call before finalize().
         */
        setSubtitleCues(cues, lang = 'eng', name = 'Subtitles') {
            if (!Array.isArray(cues) || cues.length === 0) {
                this.subtitleCues = [];
                return;
            }
            this.subtitleCues = cues.filter(c => c && typeof c.text === 'string' && c.text.trim() && c.endMs > c.startMs);
            this.subtitleLang = lang || 'eng';
            this.subtitleName = String(name || 'Subtitles').slice(0, 48);
        }

        async _emitChunk(bytes) {
            if (!bytes || bytes.byteLength === 0) return;
            if (this.onWriteChunk) {
                await this.onWriteChunk(bytes);
            } else {
                this.chunksBuffer.push(bytes);
            }
        }

        async _writeDirect(bytes) {
            if (!bytes || bytes.byteLength === 0) return;
            await this._flushSlab();
            await this._emitChunk(bytes);
            this.currentFileOffset += bytes.byteLength;
        }

        async _flushSlab() {
            if (!this._slab || this._slabUsed === 0) return;
            const len = this._slabUsed;
            this._slabUsed = 0;
            if (this.onWriteChunk) {
                // Disk-streaming mode: pass subarray view directly, await write before reusing slab
                await this.onWriteChunk(this._slab.subarray(0, len));
            } else {
                // In-memory Blob mode: copy exact filled slice so slab can be reused
                this.chunksBuffer.push(this._slab.slice(0, len));
            }
        }

        /**
         * Fast synchronous buffered write into 2 MB slab.
         * Returns null when buffered in RAM (zero Promise overhead), or a Promise only when a 2 MB slab flushes.
         */
        _writeBuffered(bytes) {
            if (!bytes || bytes.byteLength === 0) return null;
            const len = bytes.byteLength;
            this.currentFileOffset += len;

            if (this._slab && this._slabUsed + len <= this.SLAB_SIZE) {
                this._slab.set(bytes, this._slabUsed);
                this._slabUsed += len;
                return null;
            }

            return (async () => {
                await this._flushSlab();
                if (this._slab && len < this.SLAB_SIZE) {
                    this._slab.set(bytes, 0);
                    this._slabUsed = len;
                } else {
                    await this._emitChunk(bytes);
                }
            })();
        }

        async init() {
            if (this.started) return;
            this.started = true;

            // Standard MP4 ftyp box (isom, iso2, avc1, mp41)
            const ftyp = box(
                'ftyp',
                new Uint8Array([0x69, 0x73, 0x6f, 0x6d]), // major_brand: isom
                u32be(512),                                // minor_version: 512
                new Uint8Array([
                    0x69, 0x73, 0x6f, 0x6d, // isom
                    0x69, 0x73, 0x6f, 0x32, // iso2
                    0x61, 0x76, 0x63, 0x31, // avc1
                    0x6d, 0x70, 0x34, 0x31  // mp41
                ])
            );
            this.ftypSize = ftyp.byteLength;
            await this._writeDirect(ftyp);

            // 64-bit extended-size mdat header (16 bytes: size=1, 'mdat', largesize=0 placeholder)
            this.mdatHeaderOffset = this.currentFileOffset;
            const mdatHdr = new Uint8Array(16);
            mdatHdr[3] = 1; // size === 1 means 64-bit largesize follows
            mdatHdr[4] = 0x6d; // m
            mdatHdr[5] = 0x64; // d
            mdatHdr[6] = 0x61; // a
            mdatHdr[7] = 0x74; // t
            if (this.chunksBuffer) {
                this.mdatHeaderChunkIndex = this.chunksBuffer.length;
            }
            await this._writeDirect(mdatHdr);
        }

        /**
         * Feed one HLS MPEG-TS segment in playback order.
         * @param {Uint8Array} rawSegmentBytes
         * @param {boolean} isDiscontinuity
         */
        async pushTsSegment(rawSegmentBytes, isDiscontinuity = false) {
            if (!this.started) await this.init();
            const aligned = alignTsSegment(rawSegmentBytes);
            if (aligned.byteLength < 188) return;

            const pesVideoUnits = [];
            const pesAudioUnits = [];
            const activePes = new Map(); // pid -> Uint8Array[]

            const flushPidPes = (pid) => {
                const list = activePes.get(pid);
                if (!list || list.length === 0) return;
                activePes.delete(pid);
                const full = list.length === 1 ? list[0] : concatBytes(list);
                if (pid === this.videoPid) {
                    pesVideoUnits.push(full);
                } else if (pid === this.audioPid) {
                    pesAudioUnits.push(full);
                }
            };

            // Pass 1: Demux 188-byte TS packets, discover PAT/PMT, assemble PES packets
            for (let off = 0; off < aligned.byteLength; off += 188) {
                if (aligned[off] !== 0x47) continue;
                const pusi = (aligned[off + 1] & 0x40) !== 0;
                const pid = ((aligned[off + 1] & 0x1f) << 8) | aligned[off + 2];
                const afc = (aligned[off + 3] >>> 4) & 0x03;
                if ((afc & 0x01) === 0) continue; // no payload

                let payloadPos = off + 4;
                if ((afc & 0x02) !== 0) {
                    const afLen = aligned[payloadPos];
                    payloadPos += 1 + afLen;
                }
                if (payloadPos >= off + 188) continue;

                const payload = aligned.subarray(payloadPos, off + 188);

                if (pid === 0x0000) {
                    this._parsePat(payload, pusi);
                    continue;
                }
                if (pid === this.pmtPid && this.pmtPid > 0) {
                    this._parsePmt(payload, pusi);
                    continue;
                }

                if (pid === this.videoPid || pid === this.audioPid) {
                    if (pusi) {
                        flushPidPes(pid);
                        activePes.set(pid, [payload]);
                    } else if (activePes.has(pid)) {
                        activePes.get(pid).push(payload);
                    }
                }
            }

            // Flush end-of-segment PES packets cleanly (no dropped trailing frames!)
            if (this.videoPid > 0) flushPidPes(this.videoPid);
            if (this.audioPid > 0) flushPidPes(this.audioPid);

            if (this.unsupportedCodec) {
                return;
            }

            // Pass 2: Parse elementary units (H.264 access units & AAC ADTS frames)
            const segVideoFrames = [];
            for (let i = 0; i < pesVideoUnits.length; i++) {
                const unit = this._parseVideoPes(pesVideoUnits[i]);
                if (unit) segVideoFrames.push(unit);
            }

            const segAudioFrames = [];
            for (let i = 0; i < pesAudioUnits.length; i++) {
                const frames = this._parseAudioPes(pesAudioUnits[i]);
                for (let j = 0; j < frames.length; j++) segAudioFrames.push(frames[j]);
            }

            // Pass 3: Timeline stitching & discontinuity normalization
            if (segVideoFrames.length > 0 || segAudioFrames.length > 0) {
                this._normalizeSegmentTimestamps(segVideoFrames, segAudioFrames, isDiscontinuity);
            }

            // Pass 4: Write raw AVCC video frames & raw AAC audio frames into 2 MB buffered mdat slabs
            for (let i = 0; i < segVideoFrames.length; i++) {
                const vf = segVideoFrames[i];
                const sampleOffset = this.currentFileOffset;
                const flushPromise = this._writeBuffered(vf.data);
                if (flushPromise) await flushPromise;
                this.mdatPayloadBytes += vf.data.byteLength;
                this.videoSamples.push({
                    offset: sampleOffset,
                    size: vf.data.byteLength,
                    dts: vf.normDts,
                    pts: vf.normPts,
                    isKey: vf.isKey
                });
            }

            for (let i = 0; i < segAudioFrames.length; i++) {
                const af = segAudioFrames[i];
                const sampleOffset = this.currentFileOffset;
                const flushPromise = this._writeBuffered(af.data);
                if (flushPromise) await flushPromise;
                this.mdatPayloadBytes += af.data.byteLength;
                this.audioSamples.push({
                    offset: sampleOffset,
                    size: af.data.byteLength,
                    dts: af.normDts
                });
            }
        }

        /**
         * Feed an audio-only MPEG-TS (or raw ADTS) segment from a separate #EXT-X-MEDIA:TYPE=AUDIO playlist
         * without disturbing the video track's PAT/PMT PID mapping.
         */
        async pushSeparateAudioSegment(rawAudioBytes, isDiscontinuity = false) {
            if (!this.started) await this.init();
            if (!rawAudioBytes || rawAudioBytes.byteLength < 7) return;

            const segAudioFrames = [];
            const aligned = alignTsSegment(rawAudioBytes);

            if (aligned.byteLength >= 188) {
                // Separate local PAT/PMT scan so audio PID never collides with video PID
                let localPmtPid = -1;
                let localAudPid = -1;
                const activePes = new Map();
                const pesList = [];

                const flushAudPes = (pid) => {
                    const arr = activePes.get(pid);
                    if (!arr || arr.length === 0) return;
                    activePes.delete(pid);
                    pesList.push(arr.length === 1 ? arr[0] : concatBytes(arr));
                };

                for (let off = 0; off < aligned.byteLength; off += 188) {
                    if (aligned[off] !== 0x47) continue;
                    const pusi = (aligned[off + 1] & 0x40) !== 0;
                    const pid = ((aligned[off + 1] & 0x1f) << 8) | aligned[off + 2];
                    const afc = (aligned[off + 3] >>> 4) & 0x03;
                    if ((afc & 0x01) === 0) continue;
                    let payloadPos = off + 4;
                    if ((afc & 0x02) !== 0) payloadPos += 1 + aligned[payloadPos];
                    if (payloadPos >= off + 188) continue;
                    const payload = aligned.subarray(payloadPos, off + 188);

                    if (pid === 0x0000) {
                        let p = pusi ? (1 + payload[0]) : 0;
                        if (p + 12 <= payload.length && payload[p] === 0x00) {
                            const sl = ((payload[p + 1] & 0x0f) << 8) | payload[p + 2];
                            const end = Math.min(payload.length, p + 3 + sl - 4);
                            for (let k = p + 8; k + 4 <= end; k += 4) {
                                const pn = (payload[k] << 8) | payload[k + 1];
                                const cand = ((payload[k + 2] & 0x1f) << 8) | payload[k + 3];
                                if (pn !== 0 && cand > 0) { localPmtPid = cand; break; }
                            }
                        }
                        continue;
                    }
                    if (pid === localPmtPid && localPmtPid > 0) {
                        let p = pusi ? (1 + payload[0]) : 0;
                        if (p + 12 <= payload.length && payload[p] === 0x02) {
                            const sl = ((payload[p + 1] & 0x0f) << 8) | payload[p + 2];
                            const pil = ((payload[p + 10] & 0x0f) << 8) | payload[p + 11];
                            const end = Math.min(payload.length, p + 3 + sl - 4);
                            let k = p + 12 + pil;
                            while (k + 5 <= end) {
                                const st = payload[k];
                                const ep = ((payload[k + 1] & 0x1f) << 8) | payload[k + 2];
                                const eil = ((payload[k + 3] & 0x0f) << 8) | payload[k + 4];
                                if (st === 0x0f || st === 0x11) { localAudPid = ep; break; }
                                k += 5 + eil;
                            }
                        }
                        continue;
                    }
                    if (pid === localAudPid && localAudPid > 0) {
                        if (pusi) {
                            flushAudPes(pid);
                            activePes.set(pid, [payload]);
                        } else if (activePes.has(pid)) {
                            activePes.get(pid).push(payload);
                        }
                    }
                }
                if (localAudPid > 0) flushAudPes(localAudPid);

                for (let i = 0; i < pesList.length; i++) {
                    const frames = this._parseAudioPes(pesList[i]);
                    for (let j = 0; j < frames.length; j++) segAudioFrames.push(frames[j]);
                }
            } else {
                // Raw ADTS AAC elementary stream segment (e.g. .aac chunks)
                let pos = 0;
                // Skip optional ID3v2 header
                if (rawAudioBytes.length > 10 && rawAudioBytes[0] === 0x49 && rawAudioBytes[1] === 0x44 && rawAudioBytes[2] === 0x33) {
                    const id3Size = ((rawAudioBytes[6] & 0x7f) << 21) | ((rawAudioBytes[7] & 0x7f) << 14) | ((rawAudioBytes[8] & 0x7f) << 7) | (rawAudioBytes[9] & 0x7f);
                    pos = 10 + id3Size;
                }
                const fakePts = this.lastAudioNormDts >= 0
                    ? this.lastAudioNormDts + Math.round((1024 * VIDEO_TIMESCALE) / this.aacSampleRate)
                    : 0;
                let fIdx = 0;
                while (pos + 7 <= rawAudioBytes.length) {
                    if (rawAudioBytes[pos] !== 0xff || (rawAudioBytes[pos + 1] & 0xf0) !== 0xf0) { pos++; continue; }
                    const prot = rawAudioBytes[pos + 1] & 0x01;
                    const prof = (rawAudioBytes[pos + 2] >>> 6) & 0x03;
                    const srIdx = (rawAudioBytes[pos + 2] >>> 2) & 0x0f;
                    const chCfg = ((rawAudioBytes[pos + 2] & 0x01) << 2) | ((rawAudioBytes[pos + 3] >>> 6) & 0x03);
                    const fl = ((rawAudioBytes[pos + 3] & 0x03) << 11) | (rawAudioBytes[pos + 4] << 3) | ((rawAudioBytes[pos + 5] >>> 5) & 0x07);
                    const hl = prot ? 7 : 9;
                    if (srIdx >= AAC_SAMPLE_RATES.length || fl <= hl || pos + fl > rawAudioBytes.length) { pos++; continue; }
                    if (!this.hasAudioConfig) {
                        this.aacObjectType = prof + 1;
                        this.aacSampleRateIdx = srIdx;
                        this.aacSampleRate = AAC_SAMPLE_RATES[srIdx];
                        this.aacChannels = chCfg > 0 ? chCfg : 2;
                        this.hasAudioConfig = true;
                    }
                    const step90k = (1024 * VIDEO_TIMESCALE) / this.aacSampleRate;
                    segAudioFrames.push({
                        rawDts: Math.round(fakePts + fIdx * step90k),
                        data: new Uint8Array(rawAudioBytes.subarray(pos + hl, pos + fl))
                    });
                    pos += fl;
                    fIdx++;
                }
            }

            if (segAudioFrames.length === 0) return;

            const audioStep90k = (1024 * VIDEO_TIMESCALE) / this.aacSampleRate;
            if (isDiscontinuity || this.lastAudioNormDts < 0) {
                const startAnchor = this.lastAudioNormDts >= 0 ? (this.lastAudioNormDts + Math.round(audioStep90k)) : 0;
                this.audioTimeShift = startAnchor - segAudioFrames[0].rawDts;
            }
            for (let i = 0; i < segAudioFrames.length; i++) {
                const af = segAudioFrames[i];
                let normDts = af.rawDts + this.audioTimeShift;
                if (this.lastAudioNormDts >= 0 && normDts <= this.lastAudioNormDts) {
                    normDts = this.lastAudioNormDts + Math.round(audioStep90k);
                }
                af.normDts = Math.max(0, Math.round(normDts));
                this.lastRawAudioDts = af.rawDts;
                this.lastAudioNormDts = af.normDts;

                const sampleOffset = this.currentFileOffset;
                const flushPromise = this._writeBuffered(af.data);
                if (flushPromise) await flushPromise;
                this.mdatPayloadBytes += af.data.byteLength;
                this.audioSamples.push({
                    offset: sampleOffset,
                    size: af.data.byteLength,
                    dts: af.normDts
                });
            }
        }

        _parsePat(payload, pusi) {
            let pos = 0;
            if (pusi) pos += 1 + payload[0];
            if (pos + 12 > payload.length) return;
            if (payload[pos] !== 0x00) return; // table_id 0 = PAT
            const sectionLen = ((payload[pos + 1] & 0x0f) << 8) | payload[pos + 2];
            const end = Math.min(payload.length, pos + 3 + sectionLen - 4);
            let p = pos + 8;
            while (p + 4 <= end) {
                const programNum = (payload[p] << 8) | payload[p + 1];
                const pid = ((payload[p + 2] & 0x1f) << 8) | payload[p + 3];
                if (programNum !== 0 && pid > 0) {
                    this.pmtPid = pid;
                    break;
                }
                p += 4;
            }
        }

        _parsePmt(payload, pusi) {
            let pos = 0;
            if (pusi) pos += 1 + payload[0];
            if (pos + 12 > payload.length) return;
            if (payload[pos] !== 0x02) return; // table_id 2 = PMT
            const sectionLen = ((payload[pos + 1] & 0x0f) << 8) | payload[pos + 2];
            const progInfoLen = ((payload[pos + 10] & 0x0f) << 8) | payload[pos + 11];
            const end = Math.min(payload.length, pos + 3 + sectionLen - 4);
            let p = pos + 12 + progInfoLen;

            while (p + 5 <= end) {
                const streamType = payload[p];
                const elemPid = ((payload[p + 1] & 0x1f) << 8) | payload[p + 2];
                const esInfoLen = ((payload[p + 3] & 0x0f) << 8) | payload[p + 4];
                if (streamType === 0x1b) {
                    // H.264 / AVC
                    this.videoPid = elemPid;
                    this.videoStreamType = 0x1b;
                } else if (streamType === 0x24) {
                    // H.265 / HEVC
                    this.videoPid = elemPid;
                    this.videoStreamType = 0x24;
                    this.unsupportedCodec = 'HEVC';
                } else if (streamType === 0x0f || streamType === 0x11) {
                    // AAC ADTS / LATM
                    if (this.audioPid < 0 || streamType === 0x0f) {
                        this.audioPid = elemPid;
                        this.audioStreamType = streamType;
                    }
                }
                p += 5 + esInfoLen;
            }
        }

        _parsePesHeader(pes) {
            if (pes.length < 9) return null;
            if (pes[0] !== 0x00 || pes[1] !== 0x00 || pes[2] !== 0x01) return null;
            const flags = pes[7];
            const hdrLen = pes[8];
            const dataStart = 9 + hdrLen;
            if (dataStart >= pes.length) return null;

            let pts = null;
            let dts = null;
            const ptsDtsFlags = (flags >>> 6) & 0x03;
            if (ptsDtsFlags === 2 && pes.length >= 14) {
                pts = parsePesTimestamp(pes, 9);
                dts = pts;
            } else if (ptsDtsFlags === 3 && pes.length >= 19) {
                pts = parsePesTimestamp(pes, 9);
                dts = parsePesTimestamp(pes, 14);
            }
            return { pts, dts, payload: pes.subarray(dataStart) };
        }

        _parseVideoPes(pes) {
            const parsed = this._parsePesHeader(pes);
            if (!parsed || parsed.pts === null) return null;

            const nalus = splitAnnexBNalus(parsed.payload);
            const avccParts = [];
            let isKey = false;
            let hasSlice = false;

            for (let i = 0; i < nalus.length; i++) {
                const nalu = nalus[i];
                if (!nalu || nalu.length === 0) continue;
                const nalType = nalu[0] & 0x1f;

                if (nalType === 7) {
                    // SPS
                    if (!this.sps || nalu.length !== this.sps.length) {
                        this.sps = new Uint8Array(nalu);
                        this.spsMeta = parseH264Sps(this.sps);
                    }
                    continue;
                }
                if (nalType === 8) {
                    // PPS
                    if (!this.pps || nalu.length !== this.pps.length) {
                        this.pps = new Uint8Array(nalu);
                    }
                    continue;
                }
                if (nalType === 9 || nalType === 12) {
                    // Skip AUD & Filler NALs (clean MP4 AVCC)
                    continue;
                }
                if (nalType === 5) {
                    isKey = true;
                    hasSlice = true;
                } else if (nalType >= 1 && nalType <= 4) {
                    hasSlice = true;
                }

                // 4-byte length prefix + raw NALU bytes (zero re-encoding)
                const lenBuf = u32be(nalu.byteLength);
                avccParts.push(lenBuf, nalu);
            }

            if (!hasSlice || avccParts.length === 0) return null;

            return {
                rawDts: parsed.dts !== null ? parsed.dts : parsed.pts,
                rawPts: parsed.pts,
                isKey,
                data: concatBytes(avccParts)
            };
        }

        _parseAudioPes(pes) {
            const parsed = this._parsePesHeader(pes);
            if (!parsed || parsed.pts === null) return [];

            const payload = parsed.payload;
            const frames = [];
            let pos = 0;
            let frameIdx = 0;

            while (pos + 7 <= payload.length) {
                // Find ADTS 12-bit syncword 0xFFF
                if (payload[pos] !== 0xff || (payload[pos + 1] & 0xf0) !== 0xf0) {
                    pos++;
                    continue;
                }
                const layer = (payload[pos + 1] >>> 1) & 0x03;
                if (layer !== 0) {
                    pos++;
                    continue;
                }
                const protectionAbsent = payload[pos + 1] & 0x01;
                const profileMinus1 = (payload[pos + 2] >>> 6) & 0x03;
                const srIdx = (payload[pos + 2] >>> 2) & 0x0f;
                const chCfg = ((payload[pos + 2] & 0x01) << 2) | ((payload[pos + 3] >>> 6) & 0x03);
                const frameLen =
                    ((payload[pos + 3] & 0x03) << 11) |
                    (payload[pos + 4] << 3) |
                    ((payload[pos + 5] >>> 5) & 0x07);

                const hdrLen = protectionAbsent ? 7 : 9;
                if (srIdx >= AAC_SAMPLE_RATES.length || frameLen <= hdrLen || pos + frameLen > payload.length) {
                    pos++;
                    continue;
                }

                if (!this.hasAudioConfig) {
                    this.aacObjectType = profileMinus1 + 1;
                    this.aacSampleRateIdx = srIdx;
                    this.aacSampleRate = AAC_SAMPLE_RATES[srIdx];
                    this.aacChannels = chCfg > 0 ? chCfg : 2;
                    this.hasAudioConfig = true;
                }

                const frameDuration90k = (1024 * VIDEO_TIMESCALE) / this.aacSampleRate;
                const rawFrameDts = (parsed.pts + Math.round(frameIdx * frameDuration90k)) % PTS_MODULO;
                const rawAacData = new Uint8Array(payload.subarray(pos + hdrLen, pos + frameLen));

                frames.push({
                    rawDts: rawFrameDts,
                    data: rawAacData
                });

                pos += frameLen;
                frameIdx++;
            }

            return frames;
        }

        _unwrapDelta(curRaw, prevRaw) {
            let diff = curRaw - prevRaw;
            if (diff < -PTS_MODULO / 2) diff += PTS_MODULO;
            else if (diff > PTS_MODULO / 2) diff -= PTS_MODULO;
            return diff;
        }

        _normalizeSegmentTimestamps(segVideoFrames, segAudioFrames, isDiscontinuity) {
            const firstVidRaw = segVideoFrames.length > 0 ? segVideoFrames[0].rawDts : null;
            const firstAudRaw = segAudioFrames.length > 0 ? segAudioFrames[0].rawDts : null;

            if (!this.timelineInitialized) {
                const base = (firstVidRaw !== null && firstAudRaw !== null)
                    ? Math.min(firstVidRaw, firstAudRaw)
                    : (firstVidRaw !== null ? firstVidRaw : firstAudRaw);
                this.videoTimeShift = -base;
                this.audioTimeShift = -base;
                this.timelineInitialized = true;
            } else {
                // Detect explicit discontinuity OR sudden backward/huge forward timestamp jump
                let jumpDetected = Boolean(isDiscontinuity);
                if (!jumpDetected && firstVidRaw !== null && this.lastRawVideoDts !== null) {
                    const delta = this._unwrapDelta(firstVidRaw, this.lastRawVideoDts);
                    if (delta < -VIDEO_TIMESCALE || delta > VIDEO_TIMESCALE * 30) {
                        jumpDetected = true;
                    }
                }
                if (jumpDetected) {
                    // Stitch seamlessly right after the previous segment's end timestamp
                    const expectedNextVid = this.lastVideoNormDts >= 0 ? (this.lastVideoNormDts + this.avgVideoFrameTicks) : 0;
                    const expectedNextAud = this.lastAudioNormDts >= 0
                        ? (this.lastAudioNormDts + Math.round((1024 * VIDEO_TIMESCALE) / this.aacSampleRate))
                        : expectedNextVid;
                    const stitchAnchor = Math.max(expectedNextVid, expectedNextAud);

                    const segBase = (firstVidRaw !== null && firstAudRaw !== null)
                        ? Math.min(firstVidRaw, firstAudRaw)
                        : (firstVidRaw !== null ? firstVidRaw : firstAudRaw);
                    this.videoTimeShift = stitchAnchor - segBase;
                    this.audioTimeShift = stitchAnchor - segBase;
                }
            }

            // Normalize video frames (preserving exact PTS - DTS composition offset for B-frames)
            for (let i = 0; i < segVideoFrames.length; i++) {
                const vf = segVideoFrames[i];
                if (this.lastRawVideoDts !== null) {
                    // Handle 33-bit PTS wrap-around
                    if (this.lastRawVideoDts - vf.rawDts > PTS_MODULO / 2) {
                        this.videoTimeShift += PTS_MODULO;
                    }
                }
                let normDts = vf.rawDts + this.videoTimeShift;
                const ctsDelta = this._unwrapDelta(vf.rawPts, vf.rawDts);

                // Strictly monotonic DTS guard (never allow backwards DTS step)
                if (this.lastVideoNormDts >= 0 && normDts <= this.lastVideoNormDts) {
                    normDts = this.lastVideoNormDts + Math.max(1, Math.round(this.avgVideoFrameTicks));
                } else if (this.lastVideoNormDts >= 0) {
                    const step = normDts - this.lastVideoNormDts;
                    if (step > 300 && step < VIDEO_TIMESCALE) {
                        this.avgVideoFrameTicks = Math.round(this.avgVideoFrameTicks * 0.8 + step * 0.2);
                    }
                }

                vf.normDts = Math.max(0, Math.round(normDts));
                vf.normPts = Math.max(0, Math.round(vf.normDts + ctsDelta));
                this.lastRawVideoDts = vf.rawDts;
                this.lastVideoNormDts = vf.normDts;
            }

            // Normalize audio frames
            const audioStep90k = (1024 * VIDEO_TIMESCALE) / this.aacSampleRate;
            for (let i = 0; i < segAudioFrames.length; i++) {
                const af = segAudioFrames[i];
                if (this.lastRawAudioDts !== null) {
                    if (this.lastRawAudioDts - af.rawDts > PTS_MODULO / 2) {
                        this.audioTimeShift += PTS_MODULO;
                    }
                }
                let normDts = af.rawDts + this.audioTimeShift;
                if (this.lastAudioNormDts >= 0 && normDts <= this.lastAudioNormDts) {
                    normDts = this.lastAudioNormDts + Math.round(audioStep90k);
                }
                af.normDts = Math.max(0, Math.round(normDts));
                this.lastRawAudioDts = af.rawDts;
                this.lastAudioNormDts = af.normDts;
            }
        }

        /* ------------------------------------------------------------------
         * ISO-BMFF MOOV BUILDERS (mvhd, video trak, audio trak)
         * ------------------------------------------------------------------ */

        _buildAvcC() {
            const sps = this.sps || new Uint8Array([0x67, 0x64, 0x00, 0x28]);
            const pps = this.pps || new Uint8Array([0x68, 0xee, 0x3c, 0x80]);
            const cfg = new Uint8Array(11 + sps.byteLength + pps.byteLength);
            let p = 0;
            cfg[p++] = 1; // configurationVersion
            cfg[p++] = sps.length > 1 ? sps[1] : this.spsMeta.profileIdc;
            cfg[p++] = sps.length > 2 ? sps[2] : this.spsMeta.profileCompat;
            cfg[p++] = sps.length > 3 ? sps[3] : this.spsMeta.levelIdc;
            cfg[p++] = 0xff; // lengthSizeMinusOne = 3 (4-byte NALU lengths)
            cfg[p++] = 0xe1; // numOfSPS = 1
            cfg[p++] = (sps.byteLength >>> 8) & 0xff;
            cfg[p++] = sps.byteLength & 0xff;
            cfg.set(sps, p); p += sps.byteLength;
            cfg[p++] = 1; // numOfPPS = 1
            cfg[p++] = (pps.byteLength >>> 8) & 0xff;
            cfg[p++] = pps.byteLength & 0xff;
            cfg.set(pps, p);
            return box('avcC', cfg);
        }

        _buildEsds() {
            // 2-byte AudioSpecificConfig: 5 bits objectType, 4 bits sampleRateIdx, 4 bits channels, 3 bits 0
            const asc0 = ((this.aacObjectType & 0x1f) << 3) | ((this.aacSampleRateIdx >>> 1) & 0x07);
            const asc1 = ((this.aacSampleRateIdx & 0x01) << 7) | ((this.aacChannels & 0x0f) << 3);

            const esdsPayload = new Uint8Array([
                // ES_Descriptor (tag 0x03)
                0x03, 0x19,
                0x00, 0x02, // ES_ID
                0x00,       // flags
                // DecoderConfigDescriptor (tag 0x04)
                0x04, 0x11,
                0x40,       // objectTypeIndication: MPEG-4 Audio (AAC)
                0x15,       // streamType=Audio (0x05<<2 | 1)
                0x00, 0x00, 0x00, // bufferSizeDB
                0x00, 0x01, 0xf4, 0x00, // maxBitrate (128kbps hint)
                0x00, 0x01, 0xf4, 0x00, // avgBitrate
                // DecoderSpecificInfo (tag 0x05)
                0x05, 0x02,
                asc0, asc1,
                // SLConfigDescriptor (tag 0x06)
                0x06, 0x01, 0x02
            ]);
            return fullBox('esds', 0, 0, esdsPayload);
        }

        _buildStts(deltas) {
            // Run-length encode sample deltas
            const entries = [];
            for (let i = 0; i < deltas.length; i++) {
                const d = Math.max(1, deltas[i] >>> 0);
                if (entries.length > 0 && entries[entries.length - 1].delta === d) {
                    entries[entries.length - 1].count++;
                } else {
                    entries.push({ count: 1, delta: d });
                }
            }
            const buf = new Uint8Array(4 + entries.length * 8);
            const dv = new DataView(buf.buffer);
            dv.setUint32(0, entries.length);
            for (let i = 0; i < entries.length; i++) {
                dv.setUint32(4 + i * 8, entries[i].count);
                dv.setUint32(8 + i * 8, entries[i].delta);
            }
            return fullBox('stts', 0, 0, buf);
        }

        _buildCtts(samples) {
            // Version 1 ctts supports signed 32-bit composition offsets (for B-frames)
            let hasNonZero = false;
            const entries = [];
            for (let i = 0; i < samples.length; i++) {
                const offset = (samples[i].pts - samples[i].dts) | 0;
                if (offset !== 0) hasNonZero = true;
                if (entries.length > 0 && entries[entries.length - 1].offset === offset) {
                    entries[entries.length - 1].count++;
                } else {
                    entries.push({ count: 1, offset });
                }
            }
            if (!hasNonZero) return null;
            const buf = new Uint8Array(4 + entries.length * 8);
            const dv = new DataView(buf.buffer);
            dv.setUint32(0, entries.length);
            for (let i = 0; i < entries.length; i++) {
                dv.setUint32(4 + i * 8, entries[i].count);
                dv.setInt32(8 + i * 8, entries[i].offset);
            }
            return fullBox('ctts', 1, 0, buf);
        }

        _buildStss(samples) {
            const keys = [];
            for (let i = 0; i < samples.length; i++) {
                if (samples[i].isKey) keys.push(i + 1); // 1-based sample index
            }
            if (keys.length === 0) keys.push(1);
            const buf = new Uint8Array(4 + keys.length * 4);
            const dv = new DataView(buf.buffer);
            dv.setUint32(0, keys.length);
            for (let i = 0; i < keys.length; i++) {
                dv.setUint32(4 + i * 4, keys[i]);
            }
            return fullBox('stss', 0, 0, buf);
        }

        _buildStscAndCo64(samples) {
            // One sample per chunk (simplest, fastest, 100% accurate with interleaved mdat!)
            const stscBuf = new Uint8Array(4 + 12);
            const stscDv = new DataView(stscBuf.buffer);
            stscDv.setUint32(0, 1); // entry_count = 1
            stscDv.setUint32(4, 1); // first_chunk = 1
            stscDv.setUint32(8, 1); // samples_per_chunk = 1
            stscDv.setUint32(12, 1); // sample_description_index = 1

            const co64Buf = new Uint8Array(4 + samples.length * 8);
            const co64Dv = new DataView(co64Buf.buffer);
            co64Dv.setUint32(0, samples.length);
            for (let i = 0; i < samples.length; i++) {
                const off = samples[i].offset;
                const hi = Math.floor(off / 4294967296);
                const lo = off >>> 0;
                co64Dv.setUint32(4 + i * 8, hi);
                co64Dv.setUint32(8 + i * 8, lo);
            }

            return {
                stsc: fullBox('stsc', 0, 0, stscBuf),
                co64: fullBox('co64', 0, 0, co64Buf)
            };
        }

        _buildStsz(samples) {
            const buf = new Uint8Array(8 + samples.length * 4);
            const dv = new DataView(buf.buffer);
            dv.setUint32(0, 0); // variable sample size
            dv.setUint32(4, samples.length);
            for (let i = 0; i < samples.length; i++) {
                dv.setUint32(8 + i * 4, samples[i].size >>> 0);
            }
            return fullBox('stsz', 0, 0, buf);
        }

        _buildDinf() {
            const urlBox = fullBox('url ', 0, 1); // flag 1 = self-contained
            const dref = fullBox('dref', 0, 0, u32be(1), urlBox);
            return box('dinf', dref);
        }

        _buildEdts(delayMovieTicks, durationMovieTicks, mediaStartTicks = 0) {
            const entries = [];
            if (delayMovieTicks > 15) {
                entries.push({ segDur: delayMovieTicks >>> 0, mediaTime: -1 });
            }
            entries.push({ segDur: Math.max(1, durationMovieTicks) >>> 0, mediaTime: Math.max(0, Math.round(mediaStartTicks)) | 0 });

            const buf = new Uint8Array(4 + entries.length * 12);
            const dv = new DataView(buf.buffer);
            dv.setUint32(0, entries.length);
            for (let i = 0; i < entries.length; i++) {
                dv.setUint32(4 + i * 12, entries[i].segDur);
                dv.setInt32(8 + i * 12, entries[i].mediaTime);
                dv.setUint32(12 + i * 12, 0x00010000); // media_rate = 1.0
            }
            return box('edts', fullBox('elst', 0, 0, buf));
        }

        _buildVideoTrack(movieTimescale, audioFirstPts90k) {
            const samples = this.videoSamples;
            if (samples.length === 0) return { trak: null, durationMovie: 0 };

            // Compute exact per-sample DTS deltas
            const deltas = new Array(samples.length);
            let totalTicks = 0;
            for (let i = 0; i < samples.length; i++) {
                const d = (i + 1 < samples.length)
                    ? Math.max(1, samples[i + 1].dts - samples[i].dts)
                    : Math.max(1, Math.round(this.avgVideoFrameTicks));
                deltas[i] = d;
                totalTicks += d;
            }
            const durationMovie = Math.round((totalTicks / VIDEO_TIMESCALE) * movieTimescale);
            const firstVidPts = samples[0].pts;
            const syncDelayMs = (audioFirstPts90k !== null && firstVidPts > audioFirstPts90k)
                ? Math.round(((firstVidPts - audioFirstPts90k) / VIDEO_TIMESCALE) * movieTimescale)
                : 0;
            const firstCtsOffset = Math.max(0, samples[0].pts - samples[0].dts);

            const w = this.spsMeta.width || 1920;
            const h = this.spsMeta.height || 1080;

            // tkhd (version 0, flags=3: enabled + in_movie)
            const tkhdBody = new Uint8Array(80);
            const tkDv = new DataView(tkhdBody.buffer);
            tkDv.setUint32(8, 1); // track_id = 1
            tkDv.setUint32(16, (durationMovie + syncDelayMs) >>> 0);
            // Unity matrix
            tkDv.setUint32(36, 0x00010000);
            tkDv.setUint32(52, 0x00010000);
            tkDv.setUint32(68, 0x40000000);
            tkDv.setUint32(72, (w << 16) >>> 0);
            tkDv.setUint32(76, (h << 16) >>> 0);
            const tkhd = fullBox('tkhd', 0, 3, tkhdBody);

            // mdhd (version 1 for 64-bit duration safety)
            const mdhdBody = new Uint8Array(32);
            const mdDv = new DataView(mdhdBody.buffer);
            mdDv.setUint32(16, VIDEO_TIMESCALE);
            mdDv.setUint32(20, Math.floor(totalTicks / 4294967296));
            mdDv.setUint32(24, totalTicks >>> 0);
            mdDv.setUint16(28, 0x55c4); // 'und'
            const mdhd = fullBox('mdhd', 1, 0, mdhdBody);

            // hdlr
            const hdlr = fullBox('hdlr', 0, 0, new Uint8Array([
                0, 0, 0, 0,
                0x76, 0x69, 0x64, 0x65, // 'vide'
                0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                0x56, 0x69, 0x64, 0x65, 0x6f, 0x00 // "Video\0"
            ]));

            // vmhd
            const vmhd = fullBox('vmhd', 0, 1, new Uint8Array(8));

            // avc1 visual sample entry (78 bytes header + avcC)
            const avc1Hdr = new Uint8Array(78);
            const avcDv = new DataView(avc1Hdr.buffer);
            avcDv.setUint16(6, 1); // data_reference_index
            avcDv.setUint16(24, w);
            avcDv.setUint16(26, h);
            avcDv.setUint32(28, 0x00480000); // 72 dpi
            avcDv.setUint32(32, 0x00480000);
            avcDv.setUint16(40, 1); // frame_count
            avcDv.setUint16(74, 0x0018); // depth 24
            avcDv.setInt16(76, -1);
            const avc1 = box('avc1', avc1Hdr, this._buildAvcC());
            const stsd = fullBox('stsd', 0, 0, u32be(1), avc1);

            const stts = this._buildStts(deltas);
            const ctts = this._buildCtts(samples);
            const stss = this._buildStss(samples);
            const { stsc, co64 } = this._buildStscAndCo64(samples);
            const stsz = this._buildStsz(samples);

            const stblChildren = [stsd, stts];
            if (ctts) stblChildren.push(ctts);
            stblChildren.push(stss, stsc, stsz, co64);

            const stbl = box('stbl', ...stblChildren);
            const minf = box('minf', vmhd, this._buildDinf(), stbl);
            const mdia = box('mdia', mdhd, hdlr, minf);
            const trakChildren = [tkhd];
            if (syncDelayMs > 15 || firstCtsOffset > 0) {
                trakChildren.push(this._buildEdts(syncDelayMs, durationMovie, firstCtsOffset));
            }
            trakChildren.push(mdia);
            const trak = box('trak', ...trakChildren);

            return { trak, durationMovie: durationMovie + syncDelayMs };
        }

        _buildAudioTrack(movieTimescale, videoFirstPts90k) {
            const samples = this.audioSamples;
            if (samples.length === 0) return { trak: null, durationMovie: 0 };

            const sr = this.aacSampleRate || 44100;
            const deltas = new Array(samples.length).fill(1024);
            const totalSamples = samples.length * 1024;
            const durationMovie = Math.round((totalSamples / sr) * movieTimescale);
            const firstAudPts = samples[0].dts;
            const syncDelayMs = (videoFirstPts90k !== null && firstAudPts > videoFirstPts90k)
                ? Math.round(((firstAudPts - videoFirstPts90k) / VIDEO_TIMESCALE) * movieTimescale)
                : 0;

            // tkhd
            const tkhdBody = new Uint8Array(80);
            const tkDv = new DataView(tkhdBody.buffer);
            tkDv.setUint32(8, 2); // track_id = 2
            tkDv.setUint32(16, (durationMovie + syncDelayMs) >>> 0);
            tkDv.setUint16(32, 0x0100); // volume 1.0
            tkDv.setUint32(36, 0x00010000);
            tkDv.setUint32(52, 0x00010000);
            tkDv.setUint32(68, 0x40000000);
            const tkhd = fullBox('tkhd', 0, 3, tkhdBody);

            // mdhd (version 1)
            const mdhdBody = new Uint8Array(32);
            const mdDv = new DataView(mdhdBody.buffer);
            mdDv.setUint32(16, sr);
            mdDv.setUint32(20, Math.floor(totalSamples / 4294967296));
            mdDv.setUint32(24, totalSamples >>> 0);
            mdDv.setUint16(28, 0x55c4); // 'und'
            const mdhd = fullBox('mdhd', 1, 0, mdhdBody);

            // hdlr
            const hdlr = fullBox('hdlr', 0, 0, new Uint8Array([
                0, 0, 0, 0,
                0x73, 0x6f, 0x75, 0x6e, // 'soun'
                0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                0x53, 0x6f, 0x75, 0x6e, 0x64, 0x00 // "Sound\0"
            ]));

            // smhd
            const smhd = fullBox('smhd', 0, 0, new Uint8Array(4));

            // mp4a audio sample entry (28 bytes header + esds)
            const mp4aHdr = new Uint8Array(28);
            const mp4aDv = new DataView(mp4aHdr.buffer);
            mp4aDv.setUint16(6, 1); // data_reference_index
            mp4aDv.setUint16(16, this.aacChannels || 2);
            mp4aDv.setUint16(18, 16); // sampleSize 16-bit
            mp4aDv.setUint32(24, (sr << 16) >>> 0);
            const mp4a = box('mp4a', mp4aHdr, this._buildEsds());
            const stsd = fullBox('stsd', 0, 0, u32be(1), mp4a);

            const stts = this._buildStts(deltas);
            const { stsc, co64 } = this._buildStscAndCo64(samples);
            const stsz = this._buildStsz(samples);

            const stbl = box('stbl', stsd, stts, stsc, stsz, co64);
            const minf = box('minf', smhd, this._buildDinf(), stbl);
            const mdia = box('mdia', mdhd, hdlr, minf);
            const trakChildren = [tkhd];
            if (syncDelayMs > 15) {
                trakChildren.push(this._buildEdts(syncDelayMs, durationMovie, 0));
            }
            trakChildren.push(mdia);
            const trak = box('trak', ...trakChildren);

            return { trak, durationMovie: durationMovie + syncDelayMs };
        }

        async _writeSubtitleSamplesToMdat(totalDurationMs) {
            this.subtitleSamples = [];
            if (!this.subtitleCues || this.subtitleCues.length === 0) return;

            const emptySample = new Uint8Array([0x00, 0x00]);
            let cursorMs = 0;

            const emitSubSample = async (bytes, durationMs) => {
                const dur = Math.max(1, Math.round(durationMs));
                const sampleOffset = this.currentFileOffset;
                const flushPromise = this._writeBuffered(bytes);
                if (flushPromise) await flushPromise;
                this.mdatPayloadBytes += bytes.byteLength;
                this.subtitleSamples.push({
                    offset: sampleOffset,
                    size: bytes.byteLength,
                    durationMs: dur
                });
            };

            for (let i = 0; i < this.subtitleCues.length; i++) {
                const cue = this.subtitleCues[i];
                const startMs = Math.max(cursorMs, Math.round(cue.startMs));
                const endMs = Math.max(startMs + 1, Math.round(cue.endMs));

                if (startMs > cursorMs) {
                    await emitSubSample(emptySample, startMs - cursorMs);
                    cursorMs = startMs;
                }

                let textBytes = utf8Encode(cue.text);
                if (textBytes.byteLength > 65000) {
                    textBytes = textBytes.subarray(0, 65000);
                }
                const sampleBuf = new Uint8Array(2 + textBytes.byteLength);
                sampleBuf[0] = (textBytes.byteLength >>> 8) & 0xff;
                sampleBuf[1] = textBytes.byteLength & 0xff;
                sampleBuf.set(textBytes, 2);

                await emitSubSample(sampleBuf, endMs - startMs);
                cursorMs = endMs;
            }

            if (totalDurationMs > cursorMs) {
                await emitSubSample(emptySample, totalDurationMs - cursorMs);
            }
        }

        _buildSubtitleTrack(movieTimescale) {
            const samples = this.subtitleSamples;
            if (!samples || samples.length === 0) return { trak: null, durationMovie: 0 };

            const deltas = new Array(samples.length);
            let totalMs = 0;
            for (let i = 0; i < samples.length; i++) {
                deltas[i] = Math.max(1, samples[i].durationMs);
                totalMs += deltas[i];
            }
            const durationMovie = Math.round((totalMs / 1000) * movieTimescale);

            const vidW = this.spsMeta.width || 1920;
            const vidH = this.spsMeta.height || 1080;
            const subH = Math.max(60, Math.round(vidH * 0.15));
            const subY = Math.max(0, vidH - subH);
            const fontSize = Math.max(18, Math.min(64, Math.round(vidH * 0.045)));

            // tkhd (version 0, flags=3: enabled + in_movie)
            const tkhdBody = new Uint8Array(80);
            const tkDv = new DataView(tkhdBody.buffer);
            tkDv.setUint32(8, 3); // track_id = 3
            tkDv.setUint32(16, durationMovie >>> 0);
            tkDv.setInt16(28, -1); // layer = -1 (above video)
            tkDv.setUint16(30, 2); // alternate_group = 2
            // Unity matrix with bottom translation for subtitle box
            tkDv.setUint32(36, 0x00010000);
            tkDv.setUint32(52, 0x00010000);
            tkDv.setUint32(64, (subY << 16) >>> 0); // ty
            tkDv.setUint32(68, 0x40000000);
            tkDv.setUint32(72, (vidW << 16) >>> 0);
            tkDv.setUint32(76, (subH << 16) >>> 0);
            const tkhd = fullBox('tkhd', 0, 3, tkhdBody);

            // mdhd (version 1, timescale = 1000ms)
            const mdhdBody = new Uint8Array(32);
            const mdDv = new DataView(mdhdBody.buffer);
            mdDv.setUint32(16, 1000);
            mdDv.setUint32(20, Math.floor(totalMs / 4294967296));
            mdDv.setUint32(24, totalMs >>> 0);
            mdDv.setUint16(28, iso639LangToPack(this.subtitleLang));
            const mdhd = fullBox('mdhd', 1, 0, mdhdBody);

            // hdlr ('sbtl' timed text subtitle handler)
            const nameBytes = utf8Encode(this.subtitleName || 'Subtitles');
            const hdlrPayload = new Uint8Array(20 + nameBytes.byteLength + 1);
            hdlrPayload[4] = 0x73; // s
            hdlrPayload[5] = 0x62; // b
            hdlrPayload[6] = 0x74; // t
            hdlrPayload[7] = 0x6c; // l
            hdlrPayload.set(nameBytes, 20);
            const hdlr = fullBox('hdlr', 0, 0, hdlrPayload);

            // nmhd (Null Media Header for subtitle tracks)
            const nmhd = fullBox('nmhd', 0, 0);

            // tx3g (3GPP / MPEG-4 Timed Text / mov_text sample entry)
            const fontName = utf8Encode('Sans-Serif');
            const ftabPayload = new Uint8Array(2 + 2 + 1 + fontName.byteLength);
            const ftabDv = new DataView(ftabPayload.buffer);
            ftabDv.setUint16(0, 1); // entry_count = 1
            ftabDv.setUint16(2, 1); // font_ID = 1
            ftabPayload[4] = fontName.byteLength;
            ftabPayload.set(fontName, 5);
            const ftab = box('ftab', ftabPayload);

            const tx3gHdr = new Uint8Array(38);
            const txDv = new DataView(tx3gHdr.buffer);
            txDv.setUint16(6, 1);         // data_reference_index = 1
            txDv.setUint32(8, 0);         // displayFlags = 0
            txDv.setInt8(12, 1);          // horizontalJustification = center (1)
            txDv.setInt8(13, -1);         // verticalJustification = bottom (-1)
            // bgColorRgba (14..17) = 0,0,0,0 (transparent)
            txDv.setInt16(18, 0);         // defaultTextBox.top
            txDv.setInt16(20, 0);         // defaultTextBox.left
            txDv.setInt16(22, subH);      // defaultTextBox.bottom
            txDv.setInt16(24, vidW);      // defaultTextBox.right
            txDv.setUint16(26, 0);        // style.startChar
            txDv.setUint16(28, 0);        // style.endChar
            txDv.setUint16(30, 1);        // style.fontID = 1
            txDv.setUint8(32, 0);         // style.faceStyleFlags = normal
            txDv.setUint8(33, fontSize);  // style.fontSize
            txDv.setUint8(34, 255);       // textColor R
            txDv.setUint8(35, 255);       // textColor G
            txDv.setUint8(36, 255);       // textColor B
            txDv.setUint8(37, 255);       // textColor A
            const tx3g = box('tx3g', tx3gHdr, ftab);
            const stsd = fullBox('stsd', 0, 0, u32be(1), tx3g);

            const stts = this._buildStts(deltas);
            const { stsc, co64 } = this._buildStscAndCo64(samples);
            const stsz = this._buildStsz(samples);

            const stbl = box('stbl', stsd, stts, stsc, stsz, co64);
            const minf = box('minf', nmhd, this._buildDinf(), stbl);
            const mdia = box('mdia', mdhd, hdlr, minf);
            const trak = box('trak', tkhd, mdia);

            return { trak, durationMovie };
        }

        /**
         * Finalizes the MP4 by writing any embedded tx3g subtitle samples + complete moov box
         * and patching the 64-bit mdat header.
         * Returns { chunks, videoSamples, audioSamples, subtitleSamples, durationSec, unsupportedCodec }.
         */
        async finalize() {
            if (!this.started) await this.init();

            const movieTimescale = 1000;
            const firstVidPts = this.videoSamples.length > 0 ? this.videoSamples[0].pts : null;
            const firstAudPts = this.audioSamples.length > 0 ? this.audioSamples[0].dts : null;
            const vid = this._buildVideoTrack(movieTimescale, firstAudPts);
            const aud = this._buildAudioTrack(movieTimescale, firstVidPts);
            const baseDurationMs = Math.max(vid.durationMovie, aud.durationMovie);

            // Write native tx3g subtitle samples directly into mdat BEFORE flushing slab & building moov
            if (this.subtitleCues && this.subtitleCues.length > 0) {
                await this._writeSubtitleSamplesToMdat(baseDurationMs);
            }
            const sub = this._buildSubtitleTrack(movieTimescale);
            const totalDurationMs = Math.max(baseDurationMs, sub.durationMovie);

            // mvhd (version 0)
            const mvhdBody = new Uint8Array(96);
            const mvDv = new DataView(mvhdBody.buffer);
            mvDv.setUint32(8, movieTimescale);
            mvDv.setUint32(12, totalDurationMs >>> 0);
            mvDv.setUint32(16, 0x00010000); // rate 1.0
            mvDv.setUint16(20, 0x0100);     // volume 1.0
            // Unity matrix
            mvDv.setUint32(32, 0x00010000);
            mvDv.setUint32(48, 0x00010000);
            mvDv.setUint32(64, 0x40000000);
            mvDv.setUint32(92, sub.trak ? 4 : 3); // next_track_id
            const mvhd = fullBox('mvhd', 0, 0, mvhdBody);

            const moovChildren = [mvhd];
            if (vid.trak) moovChildren.push(vid.trak);
            if (aud.trak) moovChildren.push(aud.trak);
            if (sub.trak) moovChildren.push(sub.trak);
            const moov = box('moov', ...moovChildren);

            // Flush remaining buffered mdat slab before writing moov, then release slab RAM
            await this._flushSlab();
            this._slab = null;
            await this._writeDirect(moov);

            // Patch 64-bit mdat largesize = 16 + mdatPayloadBytes
            const fullMdatSize = 16 + this.mdatPayloadBytes;
            const sizeBytes = u64be(fullMdatSize);
            if (this.onPatchMdatSize) {
                await this.onPatchMdatSize(this.mdatHeaderOffset + 8, sizeBytes);
            } else if (this.chunksBuffer && this.mdatHeaderChunkIndex >= 0) {
                const patchedHdr = new Uint8Array(this.chunksBuffer[this.mdatHeaderChunkIndex]);
                patchedHdr.set(sizeBytes, 8);
                this.chunksBuffer[this.mdatHeaderChunkIndex] = patchedHdr;
            }

            return {
                chunks: this.chunksBuffer,
                videoSamples: this.videoSamples.length,
                audioSamples: this.audioSamples.length,
                subtitleSamples: this.subtitleSamples.length,
                durationSec: totalDurationMs / 1000,
                unsupportedCodec: this.unsupportedCodec
            };
        }
    }

    global.LosslessTsToMp4Muxer = LosslessTsToMp4Muxer;
    global.alignTsSegment = alignTsSegment;
    global.parseSubtitleTextToCues = parseSubtitleTextToCues;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { LosslessTsToMp4Muxer, alignTsSegment, parseSubtitleTextToCues };
    }
})(typeof window !== 'undefined' ? window : globalThis);
