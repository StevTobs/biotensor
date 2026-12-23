/**
 * B-14: pretrained weights that are missing or damaged after the AI Engine was installed. Shows which files, how big
 * and from where, and downloads them again only when the user presses the button. The files, the server and the
 * SHA-256 are pinned in the installer (the same as the AI Engine install); a file is only used once it checks out.
 */
import { useCallback, useState } from 'react';
import type { ForgeError, WeightsFile } from '../../../shared/ipc';
import { t, useT } from '../i18n';
import { call, percent, useJob, useLoad, workErrorMessage } from '../work/work';

const mb = (bytes: number) => `${(bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0)} MB`;

const STATE: Record<WeightsFile['state'], () => string> = {
  ok: () => t('พร้อมใช้', 'Ready'),
  missing: () => t('ไม่มีไฟล์', 'Missing'),
  wrong_size: () => t('ไฟล์ไม่ครบ', 'Incomplete'),
  corrupt: () => t('ไฟล์เสีย (ไม่ตรงกับที่ตรวจสอบไว้)', 'Damaged (does not match its checksum)'),
};

function repairErrorMessage(error: ForgeError): string {
  if (error.code === 'BT-ENG-2403' && error.reason === 'network')
    return t(
      'ดาวน์โหลดไม่สำเร็จ ตรวจการเชื่อมต่ออินเทอร์เน็ตแล้วลองอีกครั้ง (ไม่มีไฟล์ค้าง ไฟล์เดิมไม่ถูกแตะ)',
      'The download failed. Check the internet connection and try again (no partial file was left; nothing was replaced).',
    );
  if (error.code === 'BT-ENG-2403' && error.reason === 'weights')
    return t(
      'ไฟล์ที่ดาวน์โหลดมาไม่ตรงกับที่ตรวจสอบไว้ จึงไม่ถูกใช้ ลองอีกครั้งภายหลัง',
      'The downloaded file does not match its checksum, so it was not used. Try again later.',
    );
  if (error.code === 'BT-ENG-2404')
    return t(
      'พื้นที่ดิสก์ไม่พอสำหรับไฟล์น้ำหนักตั้งต้น ลบไฟล์ที่ไม่ใช้แล้วลองอีกครั้ง',
      'Not enough disk space for the pretrained weights. Free some space and try again.',
    );
  if (error.code === 'BT-ENG-2402')
    return t(
      'รอให้งานที่กำลังทำ (Train การติดตั้ง หรือการดาวน์โหลดอีกรายการ) เสร็จก่อน',
      'Wait for the running job (Training, installation or another download) to finish first',
    );
  return workErrorMessage(error);
}

export function WeightsRecovery({
  verify,
  onRepaired,
}: {
  /** also check each file's SHA-256 (after the engine reported a damaged file) */
  verify: boolean;
  onRepaired: () => void;
}) {
  const tr = useT();
  const loader = useCallback(() => call('ai.weights', verify ? { verify: true } : {}), [verify]);
  const { value: status, reload } = useLoad(loader);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const [done, setDone] = useState(false);

  const job = useJob(
    jobId,
    useCallback(
      (j: { status: string; error: ForgeError | null }) => {
        setJobId(null);
        if (j.status === 'failed' && j.error) setError(j.error);
        if (j.status === 'completed') {
          setDone(true);
          onRepaired();
        }
        reload();
      },
      [reload, onRepaired],
    ),
  );
  const running = jobId !== null;
  const bad = (status?.files ?? []).filter((f) => f.state !== 'ok');
  // a build without the pinned list still says what to do; otherwise only files that need it are shown
  if (!status || (status.reason !== 'no_manifest' && bad.length === 0 && !done && !running)) return null;
  const need = bad.reduce((a, f) => a + f.bytes, 0);
  const hosts = [...new Set(bad.map((f) => f.host).filter(Boolean))].join(', ');

  const repair = async () => {
    setError(null);
    setDone(false);
    const res = await call('ai.repairWeights', {});
    if (res.ok) setJobId(res.value.job_id);
    else setError(res.error);
  };

  return (
    <div className="bt-alert bt-alert--warning" role="status" data-testid="weights-recovery">
      <div>
        {done && bad.length === 0 ? (
          <p data-testid="weights-repaired">
            {tr(
              'ติดตั้งน้ำหนักตั้งต้นครบแล้ว ตรวจสอบ SHA-256 ผ่าน เริ่ม Train ได้',
              'The pretrained weights are in place and passed the SHA-256 check. You can start Training.',
            )}
          </p>
        ) : (
          <>
            <p>
              {tr(
                'โมเดลบางตัวต้องใช้น้ำหนักตั้งต้น (Pretrained) ที่ไม่พร้อมใช้บนเครื่องนี้:',
                'Some models need pretrained weights that are not usable on this computer:',
              )}
            </p>
            <ul data-testid="weights-files">
              {bad.map((f) => (
                <li key={f.key}>
                  {f.file} · {mb(f.bytes)} · {STATE[f.state]()}
                </li>
              ))}
            </ul>
            {status.can_repair ? (
              <>
                <p className="bt-caption">
                  {tr(
                    `ดาวน์โหลดใหม่ ${mb(need)} จาก ${hosts} (แหล่งเดียวกับตอนติดตั้ง AI Engine) ตรวจ SHA-256 ก่อนใช้ ไฟล์ที่ใช้ได้อยู่แล้วไม่ถูกเขียนทับ`,
                    `Downloads ${mb(need)} again from ${hosts} (the same source as the AI Engine install), checked by SHA-256 before use. Files that are fine are not rewritten.`,
                  )}
                </p>
                {running ? (
                  <div className="dataset-tools__row">
                    <span data-testid="weights-progress">
                      {tr('กำลังดาวน์โหลด…', 'Downloading…')} {percent(job?.progress ?? 0, 0)}
                    </span>
                    <button
                      type="button"
                      className="bt-btn bt-btn--ghost bt-btn--sm"
                      onClick={() => {
                        if (jobId) void call('job.cancel', { id: jobId });
                      }}
                      data-testid="weights-cancel"
                    >
                      {tr('ยกเลิก', 'Cancel')}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="bt-btn bt-btn--secondary"
                    onClick={() => void repair()}
                    data-testid="weights-repair"
                  >
                    {tr('ดาวน์โหลดน้ำหนักตั้งต้นใหม่', 'Download the pretrained weights again')}
                  </button>
                )}
              </>
            ) : (
              <p className="bt-caption" data-testid="weights-cannot-repair">
                {tr(
                  'โปรแกรมรุ่นนี้ดาวน์โหลดน้ำหนักตั้งต้นเองไม่ได้ ติดตั้ง AI Engine ใหม่จากหน้าหลัก หรือให้ทีม IT คัดลอกไฟล์ข้างบนไปที่โฟลเดอร์ weights ของโปรแกรม',
                  'This build cannot download the pretrained weights itself. Install the AI Engine again from Home, or ask IT to copy the files above into the app’s weights folder.',
                )}
              </p>
            )}
          </>
        )}
        {error && (
          <p role="alert" data-testid="weights-error">
            {repairErrorMessage(error)}
          </p>
        )}
      </div>
    </div>
  );
}
