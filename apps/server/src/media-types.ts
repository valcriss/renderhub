// Accepted asset types and the check that the first bytes agree with the declaration.
// SVG and other formats that can carry scripts are left out on purpose.
const ascii = (head: Buffer, start: number, text: string) => head.subarray(start, start + text.length).toString('latin1') === text;
const bytes = (head: Buffer, ...expected: number[]) => expected.every((byte, index) => head[index] === byte);
const text = (head: Buffer) => !head.includes(0);

const SIGNATURES: Record<string, (head: Buffer) => boolean> = {
  'image/png': (head) => bytes(head, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
  'image/jpeg': (head) => bytes(head, 0xff, 0xd8, 0xff),
  'image/webp': (head) => ascii(head, 0, 'RIFF') && ascii(head, 8, 'WEBP'),
  'audio/wav': (head) => ascii(head, 0, 'RIFF') && ascii(head, 8, 'WAVE'),
  'audio/mpeg': (head) => ascii(head, 0, 'ID3') || (head[0] === 0xff && (head[1]! & 0xe0) === 0xe0),
  'audio/ogg': (head) => ascii(head, 0, 'OggS'),
  'audio/flac': (head) => ascii(head, 0, 'fLaC'),
  'video/mp4': (head) => ascii(head, 4, 'ftyp'),
  'video/webm': (head) => bytes(head, 0x1a, 0x45, 0xdf, 0xa3),
  'text/plain': text,
  'text/vtt': text,
  'application/x-subrip': text,
  'application/json': text,
};

export const ACCEPTED_TYPES = Object.keys(SIGNATURES);

/** A coarse check on the first bytes, not a validation of the whole media. */
export const looksLike = (contentType: string, head: Buffer) => SIGNATURES[contentType]?.(head) ?? false;
