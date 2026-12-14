/**
 * BT-04.06.16 Evaluation report as PDF, and BT-04.06.12 camera frames for model tests.
 *
 * The report HTML is built here in the main process from data the engine host returned (never from page HTML),
 * every value is escaped, and the page is rendered without JavaScript, then printed to PDF.
 */

export interface ReportRun {
  id: number;
  architecture: string;
  status: string;
  started_at: string | null;
  ended_at: string | null;
  config: Record<string, unknown>;
  hardware: { device?: string; gpu?: string | null } | null;
  model?: { name?: string; version?: number | null; sha256?: string } | null;
  dataset_version?: { name?: string | null } | null;
}

export interface ReportDetail {
  run_id: number;
  epochs: Record<string, number>[];
  evaluation: Record<string, unknown> | null;
  classes: { id: number; name: string }[] | null;
  split: Record<string, number>;
}

/** Numbers and strings as text; anything else (objects, null) as '-'. */
export function scalar(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '-';
}

export function escapeHtml(v: unknown): string {
  return scalar(v === null || v === undefined ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const pct = (v: unknown): string =>
  typeof v === 'number' && Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : '-';

function table(head: string[], rows: string[][]): string {
  return (
    `<table><thead><tr>${head.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>` +
    rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('') +
    '</tbody></table>'
  );
}

/** Small inline SVG line chart (no scripts, no external resources). */
function lineChart(series: { name: string; points: [number, number][] }[], yMax: number | null): string {
  const all = series.flatMap((s) => s.points);
  if (all.length < 2) return '';
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y1 = yMax ?? Math.max(...ys, 1e-9);
  const W = 520;
  const H = 160;
  const sx = (x: number) => 40 + ((x - x0) / (x1 - x0 || 1)) * (W - 50);
  const sy = (y: number) => H - 20 - (Math.max(0, Math.min(y, y1)) / y1) * (H - 30);
  const colors = ['#0F6E56', '#B4531A', '#3456A8', '#7A3E9D'];
  const paths = series
    .map(
      (s, i) =>
        `<polyline fill="none" stroke="${colors[i % colors.length] ?? '#000'}" stroke-width="2" points="${s.points
          .map((p) => `${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`)
          .join(' ')}"/>`,
    )
    .join('');
  const legend = series
    .map(
      (s, i) =>
        `<text x="${String(50 + i * 130)}" y="12" font-size="10" fill="${colors[i % colors.length] ?? '#000'}">${escapeHtml(s.name)}</text>`,
    )
    .join('');
  return `<svg width="${String(W)}" height="${String(H)}" viewBox="0 0 ${String(W)} ${String(H)}"><rect x="40" y="10" width="${String(W - 50)}" height="${String(H - 30)}" fill="none" stroke="#ccc"/>${paths}${legend}</svg>`;
}

export function reportHtml(
  run: ReportRun,
  detail: ReportDetail,
  projectName: string,
  generatedAt: Date,
): string {
  const ev = detail.evaluation ?? {};
  const names = new Map((detail.classes ?? []).map((c, i) => [i, c.name]));
  const detection = ev['task'] === 'detection' || ev['task'] === 'instance-segmentation';
  const kpis: [string, unknown][] = detection
    ? [
        ['mAP@0.5', ev['map50']],
        ['mAP@0.5:0.95', ev['map']],
        ['Precision', ev['precision']],
        ['Recall', ev['recall']],
        ['F1', ev['f1']],
        [ev['iou_kind'] === 'mask' ? 'Mask IoU' : 'IoU', ev['mean_iou']],
      ]
    : [
        ['Accuracy', ev['accuracy']],
        ['Precision (macro)', ev['macro_precision']],
        ['Recall (macro)', ev['macro_recall']],
        ['F1 (macro)', ev['macro_f1']],
      ];
  const perClass = Array.isArray(ev['per_class']) ? (ev['per_class'] as Record<string, unknown>[]) : [];
  const classRows = perClass.map((c, i) =>
    detection
      ? [
          names.get(i) ?? `#${String(i)}`,
          pct(c['ap50']),
          pct(c['precision']),
          pct(c['recall']),
          scalar(c['support']),
        ]
      : [
          names.get(i) ?? `#${String(i)}`,
          pct(c['precision']),
          pct(c['recall']),
          pct(c['f1']),
          scalar(c['support']),
        ],
  );
  const metricKey = detection ? 'val_map50' : 'val_accuracy';
  const chart = lineChart(
    [
      {
        name: 'Train loss',
        points: detail.epochs
          .filter((e) => typeof e['train_loss'] === 'number')
          .map((e) => [e['epoch'] ?? 0, e['train_loss'] ?? 0]),
      },
      {
        name: detection ? 'Val mAP@0.5' : 'Val accuracy',
        points: detail.epochs
          .filter((e) => typeof e[metricKey] === 'number')
          .map((e) => [e['epoch'] ?? 0, e[metricKey] ?? 0]),
      },
    ],
    null,
  );
  const cfg = run.config;
  const settings: string[][] = [
    ['Model', run.architecture],
    ['Epochs', scalar(cfg['epochs'])],
    ['Batch size', scalar(cfg['batch_size'])],
    ['Learning rate', scalar(cfg['learning_rate'])],
    ['Image size', scalar(cfg['image_size'])],
    ['Seed', scalar(cfg['seed'])],
    ['Device', run.hardware?.device === 'cuda' ? `GPU ${run.hardware.gpu ?? ''}` : 'CPU'],
    ['Dataset version', run.dataset_version?.name ?? '-'],
    [
      'Split (train / val / test)',
      `${String(detail.split['train'] ?? 0)} / ${String(detail.split['val'] ?? 0)} / ${String(detail.split['test'] ?? 0)}`,
    ],
    [
      'Model version',
      run.model
        ? `v${String(run.model.version ?? '?')} · ${run.model.name ?? ''} · sha256 ${run.model.sha256 ?? ''}`
        : '-',
    ],
  ];
  return `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>BIOTENSOR Vision Forge — Evaluation report</title>
<style>
body{font-family:"Segoe UI","Leelawadee UI",Tahoma,sans-serif;color:#1d2a26;margin:28px;font-size:12px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:14px;margin:18px 0 6px;border-bottom:1px solid #d6e2dd;padding-bottom:3px}
.meta{color:#5a6b65}.kpis{display:flex;flex-wrap:wrap;gap:8px}.kpi{border:1px solid #d6e2dd;border-radius:6px;padding:6px 10px;min-width:90px}
.kpi b{display:block;font-size:16px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #d6e2dd;padding:3px 6px;text-align:left}
th{background:#eef5f2}.note{color:#5a6b65;font-size:10px;margin-top:16px}
</style></head><body>
<h1>Evaluation report — ${escapeHtml(projectName)}</h1>
<p class="meta">Run ${escapeHtml(run.id)} · ${escapeHtml(run.status)} · ${escapeHtml(run.started_at ?? '')} → ${escapeHtml(run.ended_at ?? '')} · generated ${escapeHtml(generatedAt.toISOString())}</p>
<h2>Results on the Test set (${escapeHtml(ev['images'] ?? '-')} images)</h2>
<div class="kpis">${kpis.map(([k, v]) => `<div class="kpi">${escapeHtml(k)}<b>${escapeHtml(pct(v))}</b></div>`).join('')}</div>
<h2>Per class</h2>
${table(detection ? ['Class', 'AP@0.5', 'Precision', 'Recall', 'Objects'] : ['Class', 'Precision', 'Recall', 'F1', 'Images'], classRows)}
<h2>Training curves</h2>
${chart || '<p class="meta">-</p>'}
<h2>Settings</h2>
${table(['Item', 'Value'], settings)}
<p class="note">Measured on Test images not used for training or model selection. Results depend on this dataset and do not guarantee accuracy on other data. Generated locally by BIOTENSOR Vision Forge; no data was uploaded.</p>
</body></html>`;
}

const PNG_PREFIX = 'data:image/png;base64,';
const JPEG_PREFIX = 'data:image/jpeg;base64,';
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;

/** A camera frame from the page as a data URL -> image bytes and extension, or null if it is not one. */
export function decodeFrame(dataUrl: unknown): { bytes: Buffer; ext: 'png' | 'jpg' } | null {
  if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil((MAX_FRAME_BYTES * 4) / 3) + 64) return null;
  const ext = dataUrl.startsWith(PNG_PREFIX) ? 'png' : dataUrl.startsWith(JPEG_PREFIX) ? 'jpg' : null;
  if (!ext) return null;
  const b64 = dataUrl.slice(ext === 'png' ? PNG_PREFIX.length : JPEG_PREFIX.length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
  const bytes = Buffer.from(b64, 'base64');
  const magicOk =
    ext === 'png'
      ? bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
      : bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return magicOk && bytes.length <= MAX_FRAME_BYTES ? { bytes, ext } : null;
}
