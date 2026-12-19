const crypto = require('crypto');
const QRCode = require('qrcode');
const PDFDocument = require('pdfkit');
const { signToken, verifyToken } = require('../crypto');

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

async function generateUniqueHealthId(store) {
  for (let attempt = 0; attempt < 25; attempt++) {
    let code = '';
    const bytes = crypto.randomBytes(4);
    for (let i = 0; i < 4; i++) {
      code += ALPHABET[bytes[i] % ALPHABET.length];
    }
    const healthId = `SW-${code}`;
    const existing = await store.list('patient_profiles', [['healthId', '==', healthId]]);
    if (existing.length === 0) return healthId;
  }
  throw new Error('Failed to generate unique SW-XXXX Health ID');
}

function buildQrPayload(profile, config) {
  const token = signToken(
    {
      typ: 'swasthya_health_id',
      healthId: profile.healthId,
      patientId: profile.id,
      status: profile.status,
    },
    config.qrTokenSecret,
    365 * 24 * 3600
  );
  return {
    token,
    qrUri: `${config.appBaseUrl}/?healthId=${encodeURIComponent(profile.healthId)}&qr=${encodeURIComponent(token)}`,
  };
}

function verifyQrToken(token, config) {
  const decoded = verifyToken(token, config.qrTokenSecret);
  if (!decoded || decoded.typ !== 'swasthya_health_id') return null;
  return decoded;
}

async function generateQrPngBuffer(qrText) {
  return QRCode.toBuffer(qrText, {
    type: 'png',
    width: 240,
    margin: 2,
    color: {
      dark: '#0B6E4F',
      light: '#FFFFFF',
    },
  });
}

async function generateQrDataUrl(qrText) {
  return QRCode.toDataURL(qrText, {
    width: 240,
    margin: 2,
    color: {
      dark: '#0B6E4F',
      light: '#FFFFFF',
    },
  });
}

async function generateHealthCardPdfBuffer(profile, user, config) {
  const { qrUri } = buildQrPayload(profile, config);
  const qrPng = await generateQrPngBuffer(qrUri);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A5', layout: 'landscape', margin: 28 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Green & White Branded Card Header (strictly green & white, zero blue)
    doc.rect(0, 0, doc.page.width, 72).fill('#0B6E4F');
    doc.fillColor('#FFFFFF').fontSize(20).font('Helvetica-Bold').text('SWASTHYA', 28, 18);
    doc.fontSize(9).font('Helvetica').text('Patient-Owned Digital Health ID  |  Powered by OriginStack.ai', 28, 44);

    // Card Border
    doc.rect(18, 86, doc.page.width - 36, doc.page.height - 114).lineWidth(1.5).strokeColor('#16A34A').stroke();

    // Patient Details
    doc.fillColor('#14532D').fontSize(11).font('Helvetica-Bold').text('HEALTH ID', 34, 102);
    doc.fillColor('#0B6E4F').fontSize(24).font('Helvetica-Bold').text(profile.healthId, 34, 118);

    doc.fillColor('#3A463E').fontSize(10).font('Helvetica-Bold').text('PATIENT NAME', 34, 158);
    doc.fillColor('#141A16').fontSize(14).font('Helvetica').text(profile.fullName || 'Patient', 34, 173);

    doc.fillColor('#3A463E').fontSize(10).font('Helvetica-Bold').text('ACCOUNT EMAIL', 34, 202);
    doc.fillColor('#141A16').fontSize(11).font('Helvetica').text((user && user.email) || profile.contactEmail || 'Unclaimed', 34, 217);

    doc.fillColor('#3A463E').fontSize(10).font('Helvetica-Bold').text('PROFILE STATUS', 34, 244);
    const statusText = profile.status === 'ACTIVE' ? 'Active (Self-Claimed)' : profile.status;
    doc.fillColor('#15803D').fontSize(11).font('Helvetica-Bold').text(statusText, 34, 259);

    // QR Code on right
    doc.image(qrPng, doc.page.width - 170, 102, { width: 128, height: 128 });
    doc.fillColor('#3A463E').fontSize(8).font('Helvetica').text('Scan to look up Health ID\nConsent required for records', doc.page.width - 172, 236, {
      width: 132,
      align: 'center',
    });

    // Footer Honesty / Privacy Notice
    doc.fillColor('#5C6B61').fontSize(8).font('Helvetica').text(
      'Records belong solely to the patient. Access requires explicit patient consent. Not government-issued.',
      28,
      doc.page.height - 24
    );

    doc.end();
  });
}

module.exports = {
  generateUniqueHealthId,
  buildQrPayload,
  verifyQrToken,
  generateQrPngBuffer,
  generateQrDataUrl,
  generateHealthCardPdfBuffer,
};
