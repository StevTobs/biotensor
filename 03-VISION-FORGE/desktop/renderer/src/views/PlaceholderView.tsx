import { useLang, useT } from '../i18n';
import { routeDescription, type RouteDef } from '../routes';

/** Shown for areas that are not built yet. Names the Checklist step; never shows sample data as real. */
export function PlaceholderView({ route }: { route: RouteDef }) {
  const tr = useT();
  const lang = useLang();
  return (
    <section className="bt-empty placeholder" aria-labelledby="placeholder-title">
      <span className="bt-badge bt-badge--neutral">
        {tr('ยังไม่พร้อมใช้งาน', 'Not available yet')} · {route.step}
      </span>
      <h2 id="placeholder-title" className="bt-h3">
        {routeDescription(route, lang)}
      </h2>
      <p>
        {tr(
          `ส่วนนี้จะเปิดใช้เมื่อพัฒนาขั้นตอน ${route.step} เสร็จ สิ่งที่วางแผนไว้:`,
          `This area opens when step ${route.step} is finished. Planned:`,
        )}
      </p>
      <ul>
        {route.planned.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}
