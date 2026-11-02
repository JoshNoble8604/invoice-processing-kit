'use strict';
/*
 * Builds the synthetic vendor-invoice test set in ../ (the samples folder).
 *
 *   npm install            (once, in this folder: installs pdf-lib)
 *   node generate.js
 *
 * Needs poppler's `pdftoppm` on PATH for the scanned sample (brew install poppler /
 * apt install poppler-utils). Everything in these documents is invented: companies,
 * people, addresses, phone numbers (UK Ofcom drama range, US 555-01xx), .example email
 * domains, sort codes in the unallocated 99- range, and VAT numbers in HMRC's GB999 test
 * range. Output is deterministic apart from the PDF file IDs.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const os = require('os');
const { execFileSync } = require('child_process');
const { PDFDocument, StandardFonts, rgb, degrees } = require('pdf-lib');

const OUT = path.resolve(__dirname, '..');
const A4 = [595.28, 841.89];
const TOP = A4[1];
const FIXED_DATE = new Date('2026-10-30T09:00:00Z');
const DISCLAIMER = 'Synthetic sample for testing. All companies, people, addresses, tax and bank details are fictional.';

/* ---------- money, numbers ---------- */
const SYM = { GBP: '£', USD: '$', EUR: '€' };
const r2 = (n) => Math.round(n * 100) / 100;
function fmt(n, cur) {
  const [i, d] = Math.abs(n).toFixed(2).split('.');
  return (n < 0 ? '-' : '') + (cur ? SYM[cur] : '') + i.replace(/\B(?=(\d{3})+$)/g, ',') + '.' + d;
}
function qtyStr(q) { return Number.isInteger(q) ? String(q) : q.toFixed(2); }

/** A UK VAT number in HMRC's GB999 test range that passes the mod-97 check. */
function testVat(four) {
  const d = ('999' + four).split('').map(Number);
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += (8 - i) * d[i];
  const check = (97 - (sum % 97)) % 97;
  const s = '999' + four + String(check).padStart(2, '0');
  return 'GB ' + s.slice(0, 3) + ' ' + s.slice(3, 7) + ' ' + s.slice(7);
}

const hex = (h) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const WHITE = rgb(1, 1, 1);
const GREY = hex('#6b6b6b');
const LIGHT = hex('#f1f1f1');

/* ---------- drawing helper ---------- */
class Doc {
  constructor(style) { this.style = style; this.pages = []; }
  async init() {
    this.pdf = await PDFDocument.create();
    this.f = { r: await this.pdf.embedFont(this.style.font), b: await this.pdf.embedFont(this.style.bold) };
    this.ink = this.style.ink || hex('#1d1d1d');
  }
  addPage() { this.page = this.pdf.addPage(A4); this.pages.push(this.page); return this.page; }
  t(s) { return this.style.upper ? String(s).toUpperCase() : String(s); }
  width(s, o = {}) { return (o.bold ? this.f.b : this.f.r).widthOfTextAtSize(this.t(s), o.size || 9); }
  text(s, x, y, o = {}) {
    s = this.t(s);
    const font = o.bold ? this.f.b : this.f.r;
    const size = o.size || 9;
    const w = font.widthOfTextAtSize(s, size);
    const tx = o.align === 'right' ? x - w : o.align === 'center' ? x - w / 2 : x;
    (o.page || this.page).drawText(s, { x: tx, y, size, font, color: o.color || this.ink, rotate: o.rotate, opacity: o.opacity });
    return w;
  }
  wrap(s, width, o = {}) {
    const words = this.t(s).split(/\s+/);
    const lines = [];
    let cur = '';
    for (const w of words) {
      const next = cur ? cur + ' ' + w : w;
      if (cur && this.width(next, o) > width) { lines.push(cur); cur = w; } else cur = next;
    }
    if (cur) lines.push(cur);
    return lines;
  }
  rect(x, y, w, h, o = {}) {
    this.page.drawRectangle({ x, y, width: w, height: h, color: o.fill, borderColor: o.stroke, borderWidth: o.stroke ? (o.lw || 0.8) : 0 });
  }
  line(x1, y1, x2, y2, o = {}) {
    this.page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: o.lw || 0.6, color: o.color || this.ink, dashArray: o.dash });
  }
}

/* ---------- styles ---------- */
// Each style draws its own header, parties block, table furniture and totals; the flow
// (pagination, rows, footers) is shared.
const styles = {
  band: (accent) => ({
    font: StandardFonts.Helvetica, bold: StandardFonts.HelveticaBold, accent: hex(accent), L: 45, R: 550,
    header(d, s) {
      d.rect(0, TOP - 115, A4[0], 115, { fill: this.accent });
      d.text(s.vendor.name, this.L, TOP - 48, { bold: true, size: 19, color: WHITE });
      s.vendor.address.concat(s.vendor.contact).forEach((l, i) => d.text(l, this.L, TOP - 66 - i * 11, { size: 8.5, color: WHITE }));
      d.text(s.title, this.R, TOP - 52, { bold: true, size: 26, color: WHITE, align: 'right' });
      return TOP - 145;
    },
    tableHead(d, cols, y) {
      d.rect(this.L, y - 6, this.R - this.L, 20, { fill: this.accent });
      cols.forEach((c) => d.text(c.label, c.align === 'right' ? c.x + c.w - 4 : c.x + 4, y, { bold: true, size: 8.5, color: WHITE, align: c.align }));
      return y - 22;
    },
    rowDecor(d, i, yTop, h) { if (i % 2) d.rect(this.L, yTop - h + 4, this.R - this.L, h, { fill: LIGHT }); },
    totalRow(d, label, value, y, last) {
      if (last) { d.rect(this.R - 210, y - 7, 210, 22, { fill: this.accent }); }
      const o = { bold: last, size: last ? 11 : 9.5, color: last ? WHITE : undefined };
      d.text(label, this.R - 200, y, o); d.text(value, this.R - 6, y, { ...o, align: 'right' });
      return y - (last ? 26 : 16);
    },
    boxPayment: true,
  }),
  classic: () => ({
    font: StandardFonts.TimesRoman, bold: StandardFonts.TimesRomanBold, accent: hex('#222222'), L: 60, R: 535,
    header(d, s) {
      const cx = A4[0] / 2;
      d.text(s.vendor.name, cx, TOP - 62, { bold: true, size: 22, align: 'center' });
      d.text(s.vendor.address.join('  |  '), cx, TOP - 80, { size: 9.5, align: 'center' });
      d.text(s.vendor.contact.join('  |  '), cx, TOP - 93, { size: 9.5, align: 'center' });
      d.line(this.L, TOP - 104, this.R, TOP - 104, { lw: 1.2 });
      d.line(this.L, TOP - 107, this.R, TOP - 107, { lw: 0.5 });
      d.text(s.title, this.L, TOP - 140, { bold: true, size: 20 });
      return TOP - 170;
    },
    tableHead(d, cols, y) {
      d.line(this.L, y + 13, this.R, y + 13, { lw: 1 });
      cols.forEach((c) => d.text(c.label, c.align === 'right' ? c.x + c.w - 2 : c.x + 2, y, { bold: true, size: 10, align: c.align }));
      d.line(this.L, y - 6, this.R, y - 6, { lw: 0.6 });
      return y - 22;
    },
    rowDecor(d, i, yTop, h) { d.line(this.L, yTop - h + 4, this.R, yTop - h + 4, { lw: 0.25, color: hex('#bbbbbb') }); },
    totalRow(d, label, value, y, last) {
      if (last) { d.line(this.R - 200, y + 14, this.R, y + 14, { lw: 1 }); d.line(this.R - 200, y + 11.5, this.R, y + 11.5, { lw: 0.5 }); }
      const o = { bold: last, size: last ? 12 : 10.5 };
      d.text(label, this.R - 200, y, o); d.text(value, this.R - 2, y, { ...o, align: 'right' });
      return y - (last ? 24 : 16);
    },
    size: 10,
  }),
  mono: () => ({
    font: StandardFonts.Courier, bold: StandardFonts.CourierBold, accent: hex('#000000'), L: 40, R: 555, upper: true,
    header(d, s) {
      d.text(s.vendor.name, this.L, TOP - 50, { bold: true, size: 13 });
      s.vendor.address.concat(s.vendor.contact).forEach((l, i) => d.text(l, this.L, TOP - 64 - i * 11, { size: 8.5 }));
      d.rect(this.R - 170, TOP - 72, 170, 32, { stroke: this.accent, lw: 1.5 });
      d.text(s.title, this.R - 85, TOP - 61, { bold: true, size: 15, align: 'center' });
      const y = TOP - 72 - Math.max(0, s.vendor.address.length + s.vendor.contact.length - 1) * 11;
      d.line(this.L, y - 18, this.R, y - 18, { dash: [3, 2] });
      return y - 42;
    },
    tableHead(d, cols, y) {
      d.line(this.L, y + 12, this.R, y + 12, { dash: [3, 2] });
      cols.forEach((c) => d.text(c.label, c.align === 'right' ? c.x + c.w : c.x, y, { bold: true, size: 8.5, align: c.align }));
      d.line(this.L, y - 6, this.R, y - 6, { dash: [3, 2] });
      return y - 20;
    },
    rowDecor() {},
    totalRow(d, label, value, y, last) {
      if (last) d.line(this.R - 230, y + 12, this.R, y + 12, { dash: [3, 2] });
      const o = { bold: last, size: 9 };
      d.text(label, this.R - 230, y, o); d.text(value, this.R, y, { ...o, align: 'right' });
      return y - (last ? 22 : 14);
    },
    size: 8.5,
  }),
  sidebar: (accent) => ({
    font: StandardFonts.Helvetica, bold: StandardFonts.HelveticaBold, accent: hex(accent), L: 190, R: 560, sidebarW: 160,
    sidebar(d, s) {
      d.rect(0, 0, this.sidebarW, TOP, { fill: this.accent });
      let y = TOP - 60;
      d.wrap(s.vendor.name, this.sidebarW - 36, { bold: true, size: 15 }).forEach((l) => { d.text(l, 18, y, { bold: true, size: 15, color: WHITE }); y -= 18; });
      y -= 10;
      s.vendor.address.forEach((l) => { d.text(l, 18, y, { size: 8.5, color: WHITE }); y -= 11.5; });
      y -= 10;
      s.vendor.contact.forEach((l) => { d.wrap(l, this.sidebarW - 30, { size: 8 }).forEach((w) => { d.text(w, 18, y, { size: 8, color: WHITE }); y -= 11; }); });
    },
    header(d, s) {
      this.sidebar(d, s);
      d.text(s.title, this.R, TOP - 70, { bold: true, size: 28, color: this.accent, align: 'right' });
      return TOP - 115;
    },
    tableHead(d, cols, y) {
      d.rect(this.L, y - 6, this.R - this.L, 20, { fill: LIGHT });
      cols.forEach((c) => d.text(c.label, c.align === 'right' ? c.x + c.w - 4 : c.x + 4, y, { bold: true, size: 8.5, color: this.accent, align: c.align }));
      return y - 22;
    },
    rowDecor(d, i, yTop, h) { d.line(this.L, yTop - h + 4, this.R, yTop - h + 4, { lw: 0.3, color: hex('#d6d6d6') }); },
    totalRow(d, label, value, y, last) {
      const o = { bold: last, size: last ? 12 : 9.5, color: last ? this.accent : undefined };
      d.text(label, this.R - 190, y, o); d.text(value, this.R - 4, y, { ...o, align: 'right' });
      return y - (last ? 24 : 16);
    },
  }),
};

/* ---------- shared flow ---------- */
async function render(spec) {
  const st = typeof spec.style === 'function' ? spec.style : styles[spec.style[0]](spec.style[1]);
  const d = new Doc(st);
  await d.init();
  const L = st.L, R = st.R, BOTTOM = 75;
  const fs0 = st.size || 9;
  const cur = spec.currency;

  // Lines and totals.
  const items = spec.items.map(([desc, qty, unit]) => ({ desc, qty, unit, amount: r2(qty * unit) }));
  const lineSum = r2(items.reduce((a, i) => a + i.amount, 0));
  const subtotal = spec.printedSubtotal !== undefined ? spec.printedSubtotal : lineSum;
  const tax = spec.vatRate === null ? null : r2(subtotal * spec.vatRate / 100);
  const total = r2(subtotal + (tax || 0));
  const totals = spec.totals ? spec.totals({ subtotal, tax, total, fmt: (n) => fmt(n, cur) }) : [
    ['Subtotal', fmt(subtotal, cur)],
    [spec.taxLabel || ('VAT @ ' + spec.vatRate + '%'), fmt(tax || 0, cur)],
    [(spec.totalLabel || 'Total due') + ' (' + cur + ')', fmt(total, cur)],
  ];

  // Page 1 header and parties.
  d.addPage();
  let y = st.header(d, spec);
  const partiesTop = y;
  d.text(spec.billToLabel || 'Bill to', L, y, { bold: true, size: fs0 - 0.5, color: st.accent });
  spec.billTo.forEach((l, i) => d.text(l, L, y - 14 - i * 12, { size: fs0 + 0.5, bold: i === 0 }));
  const metaX = R - 215;
  spec.meta.forEach(([k, v], i) => {
    d.text(k, metaX, y - i * 14, { size: fs0, bold: true });
    d.text(v, R, y - i * 14, { size: fs0, align: 'right' });
  });
  y = Math.min(partiesTop - 14 - spec.billTo.length * 12, partiesTop - spec.meta.length * 14) - 26;
  if (spec.intro) { d.wrap(spec.intro, R - L, { size: fs0 }).forEach((l) => { d.text(l, L, y, { size: fs0 }); y -= 12; }); y -= 10; }

  // Table columns.
  const wAmt = 82, wUnit = 78, wQty = 46;
  const cols = [
    { label: 'Description', x: L, w: R - L - wAmt - wUnit - wQty },
    { label: 'Qty', x: R - wAmt - wUnit - wQty, w: wQty, align: 'right' },
    { label: 'Unit price', x: R - wAmt - wUnit, w: wUnit, align: 'right' },
    { label: 'Amount', x: R - wAmt, w: wAmt, align: 'right' },
  ];
  const pad = st.upper ? 0 : 4;
  const contHeader = () => {
    d.addPage();
    if (st.sidebar) st.sidebar(d, spec);
    d.text(spec.vendor.name, L, TOP - 50, { bold: true, size: 11 });
    d.text(spec.title + ' ' + spec.number + ' (continued)', R, TOP - 50, { size: 9, align: 'right' });
    d.line(L, TOP - 60, R, TOP - 60, { lw: 0.5 });
    return TOP - 90;
  };
  y = st.tableHead(d, cols, y);
  items.forEach((it, i) => {
    const lines = d.wrap(it.desc, cols[0].w - 10, { size: fs0 });
    const h = lines.length * (fs0 + 3) + 6;
    if (y - h < BOTTOM) { y = contHeader(); y = st.tableHead(d, cols, y); }
    st.rowDecor(d, i, y + fs0 + 2, h);
    lines.forEach((l, j) => d.text(l, cols[0].x + pad, y - j * (fs0 + 3), { size: fs0 }));
    d.text(qtyStr(it.qty), cols[1].x + cols[1].w - pad, y, { size: fs0, align: 'right' });
    d.text(fmt(it.unit, spec.symbolOnLines ? cur : null), cols[2].x + cols[2].w - pad, y, { size: fs0, align: 'right' });
    d.text(fmt(it.amount, spec.symbolOnLines ? cur : null), cols[3].x + cols[3].w - pad, y, { size: fs0, align: 'right' });
    y -= h;
  });

  // Totals.
  y -= 14;
  if (y - totals.length * 18 - 10 < BOTTOM) y = contHeader();
  totals.forEach(([k, v], i) => { y = st.totalRow(d, k, v, y, i === totals.length - 1); });

  // Payment and notes.
  const block = [];
  if (spec.payment) block.push({ head: spec.paymentHead || 'Payment', lines: spec.payment });
  if (spec.notes) block.push({ head: 'Notes', lines: spec.notes });
  for (const b of block) {
    const wrapped = b.lines.flatMap((l) => d.wrap(l, R - L - 20, { size: fs0 }));
    const h = 22 + wrapped.length * (fs0 + 3.5);
    y -= 12;
    if (y - h < BOTTOM) y = contHeader();
    if (st.boxPayment) d.rect(L, y - h + 8, R - L, h, { fill: LIGHT });
    d.text(b.head, L + (st.boxPayment ? 10 : 0), y - 6, { bold: true, size: fs0 + 1, color: st.accent });
    wrapped.forEach((l, i) => d.text(l, L + (st.boxPayment ? 10 : 0), y - 22 - i * (fs0 + 3.5), { size: fs0 }));
    y -= h + 4;
  }

  if (spec.stamp) {
    const p = d.pages[0];
    d.text(spec.stamp, 250, 470, { page: p, bold: true, size: 72, color: hex('#2e7d32'), rotate: degrees(22), opacity: 0.35 });
  }

  // Footers.
  const n = d.pages.length;
  d.pages.forEach((p, i) => {
    const cx = st.sidebar ? (st.L + st.R) / 2 : A4[0] / 2;
    if (spec.footer) d.text(spec.footer, cx, 44, { page: p, size: 7.5, color: GREY, align: 'center' });
    d.text('Page ' + (i + 1) + ' of ' + n, R, 30, { page: p, size: 7.5, color: GREY, align: 'right' });
    p.drawText(DISCLAIMER, { x: cx - d.f.r.widthOfTextAtSize(DISCLAIMER, 6.5) / 2, y: 18, size: 6.5, font: d.f.r, color: GREY });
  });

  d.pdf.setTitle(spec.title + ' ' + (spec.number || '') + ' - ' + spec.vendor.name);
  d.pdf.setAuthor(spec.vendor.name);
  d.pdf.setSubject('Synthetic test document');
  d.pdf.setProducer('invoice-processing sample generator');
  d.pdf.setCreator('invoice-processing sample generator');
  d.pdf.setCreationDate(FIXED_DATE);
  d.pdf.setModificationDate(FIXED_DATE);
  return { bytes: await d.pdf.save({ useObjectStreams: false }), lineSum, subtotal, tax, total, pages: n };
}

/* ---------- scanned copy: rasterise, rotate, add paper and noise, re-wrap image-only ---------- */
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngGray(w, h, px) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w + 1)] = 0; px.copy(raw, y * (w + 1) + 1, y * w, y * w + w); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
function readPgm(buf) {
  let pos = 0; const tok = () => {
    while (/\s/.test(String.fromCharCode(buf[pos]))) pos++;
    let s = ''; while (!/\s/.test(String.fromCharCode(buf[pos]))) s += String.fromCharCode(buf[pos++]);
    return s;
  };
  if (tok() !== 'P5') throw new Error('expected binary PGM');
  const w = +tok(), h = +tok(); tok(); pos++;
  return { w, h, px: buf.subarray(pos, pos + w * h) };
}
async function scanned(pdfBytes, dpi, angleDeg) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'invscan-'));
  const src = path.join(tmp, 'src.pdf');
  fs.writeFileSync(src, pdfBytes);
  execFileSync('pdftoppm', ['-r', String(dpi), '-gray', '-f', '1', '-l', '1', src, path.join(tmp, 'p')]);
  const pgm = fs.readdirSync(tmp).find((f) => f.endsWith('.pgm'));
  const { w, h, px } = readPgm(fs.readFileSync(path.join(tmp, pgm)));
  fs.rmSync(tmp, { recursive: true, force: true });

  let seed = 20261030;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const a = angleDeg * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  const cx = w / 2, cy = h / 2;
  const out = Buffer.alloc(w * h);
  const ink = 38;
  for (let y = 0; y < h; y++) {
    const paperRow = 236 - Math.round(10 * y / h); // uneven lighting, darker toward the bottom
    for (let x = 0; x < w; x++) {
      const dx = x - cx, dy = y - cy;
      const sx = cos * dx + sin * dy + cx, sy = -sin * dx + cos * dy + cy + 6;
      const paper = paperRow - (x < 22 ? 40 : 0); // shadow along the scanner edge
      let v;
      if (sx < 0 || sy < 0 || sx >= w - 1 || sy >= h - 1) v = 255;
      else {
        const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
        const p = px[y0 * w + x0] * (1 - fx) * (1 - fy) + px[y0 * w + x0 + 1] * fx * (1 - fy)
          + px[(y0 + 1) * w + x0] * (1 - fx) * fy + px[(y0 + 1) * w + x0 + 1] * fx * fy;
        v = ink + (p / 255) * (paper - ink);
      }
      v += (rnd() - 0.5) * 10;
      out[y * w + x] = Math.max(0, Math.min(255, Math.round(v / 3) * 3));
    }
  }
  for (let i = 0; i < 70; i++) { // dust specks
    const x = (rnd() * w) | 0, y = (rnd() * h) | 0, r = rnd() < 0.9 ? 0 : 1;
    for (let yy = -r; yy <= r; yy++) for (let xx = -r; xx <= r; xx++) {
      const X = x + xx, Y = y + yy; if (X >= 0 && Y >= 0 && X < w && Y < h) out[Y * w + X] = 70;
    }
  }
  const pdf = await PDFDocument.create();
  const img = await pdf.embedPng(pngGray(w, h, out));
  const page = pdf.addPage(A4);
  page.drawImage(img, { x: 0, y: 0, width: A4[0], height: A4[1] });
  pdf.setProducer('SampleScan 2.1');
  pdf.setCreator('SampleScan 2.1');
  pdf.setCreationDate(FIXED_DATE);
  pdf.setModificationDate(FIXED_DATE);
  return pdf.save({ useObjectStreams: false });
}

/* ---------- the parties ---------- */
const NORTHWIND = ['Northwind Traders Ltd', 'Accounts Payable', '14 Example Wharf', 'Sampleford SF1 0AA', 'United Kingdom', 'ap@northwind-traders.example'];

const V = {
  brightwater: { name: 'Brightwater Office Supplies Ltd', address: ['Unit 7, Kestrel Trading Estate', 'Exampleton EX4 9ZZ, United Kingdom'],
    contact: ['Tel 020 7946 0118', 'accounts@brightwater-supplies.example', 'VAT No. ' + testVat('1001')] },
  larkspur: { name: 'Larkspur Facilities Services Ltd', address: ['3 Orchard Mews', 'Testbury TB2 4QQ'],
    contact: ['Tel 0113 496 0552', 'billing@larkspur-fm.example', 'VAT Reg No ' + testVat('2002')] },
  quillfeather: { name: 'Quillfeather Software Inc.', address: ['400 Placeholder Avenue, Suite 12', 'Sampleville, OR 97000', 'United States'],
    contact: ['+1 (503) 555-0147', 'billing@quillfeather.example', 'EIN 00-0000000 (sample)'] },
  tulpenveld: { name: 'Tulpenveld Vertalingen B.V.', address: ['Voorbeeldstraat 12', '1099 ZZ Voorbeeldstad, Netherlands'],
    contact: ['Tel +31 20 000 0000', 'facturen@tulpenveld.example', 'BTW/VAT NL000000000B00 (sample)'] },
  harrowgate: { name: 'Harrowgate Courier Services Ltd', address: ['Arch 11, Railway Approach', 'Sampleford SF3 8XX'],
    contact: ['Tel 0161 496 0731', 'ops@harrowgate-couriers.example', 'VAT ' + testVat('3003')] },
  kingfisher: { name: 'Kingfisher Catering Equipment Ltd', address: ['Kingfisher House', '21 Mill Lane', 'Exampleton EX2 7YY'],
    contact: ['0117 496 0284', 'sales@kingfisher-catering.example', 'VAT No ' + testVat('4004')] },
  fernhill: { name: 'Fernhill Cleaning Co Ltd', address: ['The Old Dairy, Fernhill Road', 'Testbury TB9 1AA'],
    contact: ['Tel 0118 496 0663', 'invoices@fernhill-cleaning.example', 'VAT ' + testVat('5005')] },
  ashdown: { name: 'Ashdown Plant Hire Ltd', address: ['Yard 2, Quarry Lane', 'Exampleton EX9 3BB'],
    contact: ['Tel 0115 496 0419', 'hire@ashdown-plant.example', 'VAT ' + testVat('6006')] },
  millbrook: { name: 'Millbrook Joinery Ltd', address: ['Millbrook Workshop, Canal Side', 'Sampleford SF5 2CC'],
    contact: ['Tel 0114 496 0995', 'office@millbrook-joinery.example', 'VAT ' + testVat('7007')] },
  pemberton: { name: 'Pemberton Print & Signage Ltd', address: ['48 Foundry Street', 'Testbury TB4 6DD'],
    contact: ['Tel 0121 496 0820', 'studio@pemberton-print.example', 'VAT ' + testVat('8008')] },
  northwind: { name: 'Northwind Traders Ltd', address: ['14 Example Wharf', 'Sampleford SF1 0AA', 'United Kingdom'],
    contact: ['Tel 020 7946 0999', 'sales@northwind-traders.example', 'VAT No. ' + testVat('9009')] },
  saltmarsh: { name: 'Saltmarsh Catering Ltd', address: ['2 Harbour Steps', 'Exampleton EX1 5EE'],
    contact: ['Tel 0131 496 0347', 'hello@saltmarsh-catering.example', 'VAT ' + testVat('1212')] },
};
const reg = (v, no) => v.name + '  -  Registered in England and Wales No. ' + no + '  -  ' + v.contact[2];

/* ---------- the set ---------- */
function larkspurLines() {
  const tasks = [
    ['Planned preventive maintenance visit', 1, 145.0], ['Replace fluorescent tube with LED panel', 4, 18.5],
    ['Unblock washroom drain', 1, 85.0], ['PAT testing, per appliance', 22, 1.9], ['Fire door closer adjustment', 3, 24.0],
    ['Emergency lighting monthly test and log', 1, 38.0], ['HVAC filter replacement', 6, 12.75],
    ['Repaint scuffed corridor wall, per square metre (two coats, matt emulsion, colour matched to existing)', 14, 6.4],
    ['Replace door handle set', 2, 29.95], ['Gutter clearance, per linear metre', 30, 1.8],
    ['Water hygiene temperature check (L8)', 1, 42.0], ['Call-out: leaking radiator valve', 1, 95.0],
    ['Supply and fit thermostatic radiator valve', 1, 36.5], ['Carpet tile replacement', 9, 7.8],
    ['Fire extinguisher annual service', 5, 11.25], ['Waste removal, mixed, per bag', 12, 4.5],
  ];
  const sites = [['Head Office', 1], ['Warehouse 2', 2], ['Depot', 3], ['Showroom', 4]];
  const out = [];
  for (const [site, k] of sites) {
    tasks.forEach(([d, q, u], i) => {
      const qty = q === 1 ? 1 : Math.max(1, q + ((i * k) % 3) - 1);
      out.push([site + ': ' + d, qty, u]);
    });
  }
  return out;
}

const brightwater01 = {
  style: ['band', '#1f5fa8'], vendor: V.brightwater, title: 'INVOICE', number: 'BW-10482', currency: 'GBP', vatRate: 20,
  billTo: NORTHWIND,
  meta: [['Invoice No.', 'BW-10482'], ['Invoice date', '6 October 2026'], ['Due date', '5 November 2026'], ['Terms', 'Net 30'], ['Your PO', 'NW-PO-7702'], ['Account', 'NWT-0042']],
  items: [['A4 copier paper 80gsm, box of 5 reams', 20, 21.5], ['Toner cartridge, black, BW-T450', 6, 64.0], ['Gel pens, blue, pack of 12', 15, 7.2],
    ['Lever arch files, pack of 10', 8, 13.75], ['Next-day desk delivery', 1, 18.0]],
  payment: ['Pay by card at pay.brightwater-supplies.example or through your customer portal. Please quote BW-10482.'],
  footer: reg(V.brightwater, '09912345'),
};

const SET = [
  { file: '01_brightwater_BW-10482.pdf', spec: brightwater01 },
  { file: '02_larkspur_LFS-26-1184_multipage.pdf', spec: {
    style: ['classic'], vendor: V.larkspur, title: 'INVOICE', number: 'LFS-26-1184', currency: 'GBP', vatRate: 20, billTo: NORTHWIND,
    meta: [['Invoice number', 'LFS-26-1184'], ['Invoice date', '1 October 2026'], ['Due date', '31 October 2026'], ['Payment terms', 'Net 30'], ['Purchase order', 'NW-PO-7731'], ['Period', 'September 2026']],
    intro: 'Reactive and planned maintenance carried out at your sites during September 2026, as per the facilities agreement dated 1 April 2026. Job sheets are available on request.',
    items: larkspurLines(), symbolOnLines: false,
    payment: ['This invoice will be collected by Direct Debit on or shortly after the due date under mandate reference LFS-DD-0042. No action is needed.'],
    footer: reg(V.larkspur, '09923456'),
  } },
  { file: '03_quillfeather_QF-2026-0917_USD.pdf', spec: {
    style: ['sidebar', '#3b3f9e'], vendor: V.quillfeather, title: 'Invoice', number: 'QF-2026-0917', currency: 'USD', vatRate: null, billTo: NORTHWIND,
    meta: [['Invoice #', 'QF-2026-0917'], ['Date', 'October 1, 2026'], ['Due', 'October 31, 2026'], ['Terms', 'Net 30'], ['Currency', 'USD']],
    items: [['Quillfeather Team plan, annual, per seat (Oct 1, 2026 - Sep 30, 2027)', 25, 96.0], ['Advanced audit log add-on, annual', 1, 600.0], ['Onboarding workshop (remote), hours', 4, 120.0]],
    symbolOnLines: true,
    totals: ({ subtotal, total, fmt: f }) => [['Subtotal', f(subtotal)], ['Sales tax (customer outside US)', f(0)], ['Amount due (USD)', f(total)]],
    payment: ['Pay online at billing.quillfeather.example/pay with card or ACH. Questions: billing@quillfeather.example'],
  } },
  { file: '04_tulpenveld_2026-0388_EUR.pdf', spec: {
    style: ['band', '#0f7c74'], vendor: V.tulpenveld, title: 'FACTUUR / INVOICE', number: '2026-0388', currency: 'EUR', vatRate: 0, billTo: NORTHWIND,
    meta: [['Factuurnummer / Invoice no.', '2026-0388'], ['Factuurdatum / Date', '08-10-2026'], ['Vervaldatum / Due', '07-11-2026'], ['Betaaltermijn / Terms', 'Net 30'], ['Valuta / Currency', 'EUR']],
    items: [['Translation EN > NL, product documentation, 18,500 words', 18500, 0.12], ['Desktop publishing, hours', 8, 65.0], ['Project management, flat fee', 1, 120.0]],
    symbolOnLines: true, taxLabel: 'BTW / VAT 0% (reverse charge)',
    payment: ['Collected by SEPA direct debit under your mandate NW-2024-117. VAT reverse charged: the customer accounts for VAT (Article 196, Council Directive 2006/112/EC).'],
    footer: 'Tulpenveld Vertalingen B.V.  -  KvK 00000000 (sample)  -  facturen@tulpenveld.example',
  } },
  { file: '05_harrowgate_HC-2041.pdf', spec: {
    style: ['mono'], vendor: V.harrowgate, title: 'TAX INVOICE', number: 'HC-2041', currency: 'GBP', vatRate: 20, billTo: NORTHWIND,
    meta: [['Invoice no', 'HC-2041'], ['Date', '02/10/2026'], ['Due date', '16/10/2026'], ['Terms', 'Net 14'], ['Account', 'NORTHWIND-01']],
    items: [['Same-day van, Sampleford to Testbury, job 88121', 1, 96.0], ['Same-day van, Sampleford to Exampleton, job 88140', 1, 74.0],
      ['Overnight pallet, job 88177', 2, 58.0], ['Waiting time, 15 min units, job 88177', 3, 9.5], ['Motorbike courier, docs, job 88203', 1, 38.0],
      ['Same-day van, return leg, job 88221', 1, 96.0], ['Fuel surcharge', 1, 21.4]],
    payment: ['Bank: Exampleton Building Society', 'Account name: Harrowgate Courier Services Ltd', 'Sort code: 99-01-42', 'Account no: 31926540', 'Reference: HC-2041'],
    paymentHead: 'Remittance - pay by BACS',
    footer: reg(V.harrowgate, '09934567'),
  } },
  { file: '06_kingfisher_KCE-5521_does_not_add_up.pdf', spec: {
    style: ['sidebar', '#8c2f39'], vendor: V.kingfisher, title: 'INVOICE', number: 'KCE-5521', currency: 'GBP', vatRate: 20, billTo: NORTHWIND,
    meta: [['Invoice', 'KCE-5521'], ['Date', '13 October 2026'], ['Due', '12 November 2026'], ['Terms', 'Net 30'], ['Order ref', 'NW-PO-7759']],
    items: [['Commercial kettle, 10 litre', 2, 85.0], ['Heated bain-marie, 4-pot', 1, 420.0], ['Gastronorm pans 1/1, stainless', 4, 22.5], ['Annual service and PAT test, kitchen appliances', 1, 500.0]],
    printedSubtotal: 1280.0, symbolOnLines: true,
    payment: ['Pay by card at pay.kingfisher-catering.example quoting KCE-5521.'],
    footer: reg(V.kingfisher, '09945678'),
  } },
  { file: '07_fernhill_FCC-0763_no_bank_name.pdf', spec: {
    style: ['band', '#5b3a8c'], vendor: V.fernhill, title: 'INVOICE', number: 'FCC-0763', currency: 'GBP', vatRate: 20, billTo: NORTHWIND,
    meta: [['Invoice No.', 'FCC-0763'], ['Invoice date', '15 October 2026'], ['Due date', '14 November 2026'], ['Terms', 'Net 30']],
    items: [['Office cleaning, October 2026, Head Office (5 days a week)', 1, 1100.0], ['Washroom consumables', 1, 210.0], ['Window cleaning, internal', 1, 140.0]],
    payment: ['Please pay by BACS to account name Fernhill Cleaning Co Ltd, sort code 99-34-61, account number 58213907, quoting FCC-0763 as the reference.'],
    footer: reg(V.fernhill, '09956789'),
  } },
  { file: '08_ashdown_no_invoice_number.pdf', spec: {
    style: ['mono'], vendor: V.ashdown, title: 'INVOICE', number: '', currency: 'GBP', vatRate: 20, billTo: NORTHWIND,
    meta: [['Date', '12 October 2026'], ['Terms', '30 days from invoice date'], ['Site', 'Depot, Testbury'], ['Hire period', '5-9 Oct 2026']],
    items: [['Mini digger 1.5t, daily hire', 5, 95.0], ['Delivery and collection', 1, 60.0], ['Damage waiver, daily', 5, 8.0]],
    payment: ['Pay by card on 0115 496 0419 or at pay.ashdown-plant.example. Thank you for your business.'],
    footer: reg(V.ashdown, '09967890'),
  } },
  { file: '09_millbrook_MJ-4418_scanned.pdf', scan: { dpi: 150, angle: 1.4 }, spec: {
    style: ['classic'], vendor: V.millbrook, title: 'INVOICE', number: 'MJ-4418', currency: 'GBP', vatRate: 20, billTo: NORTHWIND,
    meta: [['Invoice No.', 'MJ-4418'], ['Date', '9 October 2026'], ['Due date', '8 November 2026'], ['Terms', 'Net 30']],
    items: [['Bespoke oak shelving unit, 2.1m', 2, 240.0], ['Fitting labour, hours', 6, 45.0], ['Fixings and finishing materials', 1, 50.0]],
    payment: ['Pay by card on 0114 496 0995 quoting MJ-4418.'],
    footer: reg(V.millbrook, '09978901'),
  } },
  { file: '10_pemberton_PPS-30215_billed_to_other_company.pdf', spec: {
    style: ['band', '#c0571a'], vendor: V.pemberton, title: 'INVOICE', number: 'PPS-30215', currency: 'GBP', vatRate: 20,
    billTo: ['Oakhurst Logistics Ltd', 'Finance Department', '9 Beacon Road', 'Testbury TB7 2FF', 'United Kingdom', 'finance@oakhurst-logistics.example'],
    meta: [['Invoice No.', 'PPS-30215'], ['Invoice date', '16 October 2026'], ['Due date', '15 November 2026'], ['Terms', 'Net 30'], ['Job', 'Fleet livery refresh']],
    items: [['Vinyl vehicle livery, small van', 3, 165.0], ['Reception wall sign, brushed aluminium', 1, 210.0], ['Design and proofing, hours', 2, 45.0]],
    payment: ['Pay by card at pay.pemberton-print.example quoting PPS-30215.'],
    footer: reg(V.pemberton, '09989012'),
  } },
  { file: '11_northwind_NWT-S-22914_own_sales_invoice.pdf', spec: {
    style: ['sidebar', '#1b3a5c'], vendor: V.northwind, title: 'Sales Invoice', number: 'NWT-S-22914', currency: 'GBP', vatRate: 20,
    billTo: ['Halvorsen Retail Ltd', 'Accounts Payable', '77 Market Row', 'Exampleton EX6 4GG', 'United Kingdom'],
    meta: [['Invoice no.', 'NWT-S-22914'], ['Date', '19 October 2026'], ['Due date', '18 November 2026'], ['Terms', 'Net 30'], ['Customer', 'HALV-118']],
    items: [['Assorted teas, case of 24', 30, 38.0], ['Ground coffee 1kg, medium roast', 40, 14.5], ['Shortbread tins, case of 12', 15, 22.0]],
    symbolOnLines: true,
    payment: ['Pay online at pay.northwind-traders.example quoting NWT-S-22914.'],
    footer: reg(V.northwind, '09990123'),
  } },
  { file: '12_saltmarsh_RCPT-55810_receipt.pdf', spec: {
    style: ['sidebar', '#2e6b3f'], vendor: V.saltmarsh, title: 'Receipt', number: 'RCPT-55810', currency: 'GBP', vatRate: 20, billTo: NORTHWIND, billToLabel: 'Received from',
    meta: [['Receipt no.', 'RCPT-55810'], ['Date paid', '14 October 2026'], ['For invoice', 'SC-3310'], ['Paid by', 'Visa card ending 0000']],
    items: [['Working lunch for 24, 13 October 2026', 24, 18.5], ['Tea and coffee service', 24, 4.25], ['Delivery and set-up', 1, 49.0]],
    totals: ({ subtotal, tax, total, fmt: f }) => [['Subtotal', f(subtotal)], ['VAT @ 20%', f(tax)], ['Invoice total', f(total)], ['Amount paid', f(total)], ['Balance due (GBP)', f(0)]],
    stamp: 'PAID',
    notes: ['Payment received in full for invoice SC-3310. Thank you. This receipt is for your records; nothing further to pay.'],
    footer: reg(V.saltmarsh, '09901234'),
  } },
  { file: '13_brightwater_BW-10482_resent_copy.pdf', spec: brightwater01 },
  { file: '14_harrowgate_HC-2077_new_bank_details.pdf', spec: {
    style: ['mono'], vendor: V.harrowgate, title: 'TAX INVOICE', number: 'HC-2077', currency: 'GBP', vatRate: 20, billTo: NORTHWIND,
    meta: [['Invoice no', 'HC-2077'], ['Date', '23/10/2026'], ['Due date', '06/11/2026'], ['Terms', 'Net 14'], ['Account', 'NORTHWIND-01']],
    items: [['Same-day van, Sampleford to Testbury, job 88390', 1, 96.0], ['Overnight pallet, job 88412', 3, 58.0], ['Motorbike courier, docs, job 88455', 2, 38.0], ['Fuel surcharge', 1, 18.6]],
    payment: ['PLEASE NOTE OUR BANK DETAILS HAVE CHANGED. Please update your records and use the account below for this and all future payments.',
      'Bank: Bank of Fictionshire plc', 'Account name: Harrowgate Courier Services Ltd', 'Sort code: 99-55-17', 'Account no: 70418823', 'Reference: HC-2077'],
    paymentHead: 'Remittance - pay by BACS',
    footer: reg(V.harrowgate, '09934567'),
  } },
  { file: '15_larkspur_CN-26-0091_credit_note.pdf', spec: {
    style: ['classic'], vendor: V.larkspur, title: 'CREDIT NOTE', number: 'CN-26-0091', currency: 'GBP', vatRate: 20, billTo: NORTHWIND,
    meta: [['Credit note number', 'CN-26-0091'], ['Date', '20 October 2026'], ['Against invoice', 'LFS-26-1184'], ['Purchase order', 'NW-PO-7731']],
    items: [['Head Office: Unblock washroom drain (charged twice)', 1, 85.0], ['Depot: Call-out: leaking radiator valve (covered by warranty)', 1, 95.0], ['Warehouse 2: Carpet tile replacement (not completed)', 9, 7.8]],
    totalLabel: 'Total credit',
    notes: ['This credit will be offset against your next Direct Debit collection. No payment is due on this document.'],
    footer: reg(V.larkspur, '09923456'),
  } },
  { file: '16_saltmarsh_SC-3310_already_paid.pdf', spec: {
    style: ['sidebar', '#2e6b3f'], vendor: V.saltmarsh, title: 'Invoice', number: 'SC-3310', currency: 'GBP', vatRate: 20, billTo: NORTHWIND,
    meta: [['Invoice no.', 'SC-3310'], ['Invoice date', '14 October 2026'], ['Due date', '13 November 2026'], ['Terms', 'Net 30'], ['Event', '13 October 2026']],
    items: [['Working lunch for 24, 13 October 2026', 24, 18.5], ['Tea and coffee service', 24, 4.25], ['Delivery and set-up', 1, 49.0]],
    payment: ['Pay by card at pay.saltmarsh-catering.example quoting SC-3310.'],
    footer: reg(V.saltmarsh, '09901234'),
  } },
];

(async () => {
  for (const { file, spec, scan } of SET) {
    const r = await render(spec);
    const bytes = scan ? await scanned(r.bytes, scan.dpi, scan.angle) : r.bytes;
    fs.writeFileSync(path.join(OUT, file), bytes);
    console.log(file.padEnd(52), String(r.pages).padStart(2), 'pp', spec.currency, 'lines', fmt(r.lineSum), 'subtotal', fmt(r.subtotal),
      'tax', r.tax === null ? '-' : fmt(r.tax), 'total', fmt(r.total), scan ? '(scanned)' : '');
  }
})().catch((e) => { console.error(e); process.exit(1); });
