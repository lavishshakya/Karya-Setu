const ALLOWED_MIME_TYPES = new Map([
  ['image/jpeg', { ext: 'jpg' }],
  ['image/png', { ext: 'png' }],
  ['image/webp', { ext: 'webp' }],
  ['application/pdf', { ext: 'pdf' }],
])

function detectMimeFromBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg'
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png'
  }
  // WEBP: "RIFF" .... "WEBP"
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp'
  }
  // PDF: "%PDF-"
  if (buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf'
  }
  return null
}

export function validateUploadedFile(file) {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    return { ok: false, message: 'A non-empty file is required.' }
  }
  if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
    return { ok: false, message: 'Only JPEG, PNG, WebP images and PDF documents are allowed.' }
  }
  const detected = detectMimeFromBuffer(file.buffer)
  if (!detected || detected !== file.mimetype) {
    return { ok: false, message: 'File contents do not match an allowed image or PDF signature.' }
  }
  const { ext } = ALLOWED_MIME_TYPES.get(detected)
  return { ok: true, mimeType: detected, ext }
}
