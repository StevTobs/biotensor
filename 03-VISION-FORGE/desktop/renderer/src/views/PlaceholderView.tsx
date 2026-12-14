import type { RouteDef } from '../routes';

/** Shown for areas that are not built yet. Names the Checklist step; never shows sample data as real. */
export function PlaceholderView({ route }: { route: RouteDef }) {
  return (
    <section className="bt-empty placeholder" aria-labelledby="placeholder-title">
      <span className="bt-badge bt-badge--neutral">ยังไม่พร้อมใช้งาน · {route.step}</span>
      <h2 id="placeholder-title" className="bt-h3">
        {route.description}
      </h2>
      <p>ส่วนนี้จะเปิดใช้เมื่อพัฒนาขั้นตอน {route.step} เสร็จ สิ่งที่วางแผนไว้:</p>
      <ul>
        {route.planned.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}
