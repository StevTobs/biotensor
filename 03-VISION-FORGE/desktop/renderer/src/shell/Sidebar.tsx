import markUrl from '../../../../../07-SHARED/brand-assets/logo/biotensor-mark-dark.svg';
import { useLang, useT } from '../i18n';
import { ROUTES, hrefFor, routeLabel, type RouteDef, type RouteId } from '../routes';

export function Sidebar({ current }: { current: RouteId }) {
  const lang = useLang();
  const tr = useT();
  const GROUP_LABEL: Record<RouteDef['group'], string | null> = {
    main: null,
    pipeline: tr('ขั้นตอนงาน', 'Workflow steps'),
    system: tr('ระบบ', 'System'),
  };
  const groups: RouteDef['group'][] = ['main', 'pipeline', 'system'];
  return (
    <nav className="shell__nav" aria-label={tr('เมนูหลัก', 'Main menu')}>
      <div className="shell__brand">
        <img src={markUrl} alt="" />
        <span>
          Vision Forge
          <small>BIOTENSOR</small>
        </span>
      </div>
      {groups.map((group) => (
        <div
          key={group}
          className={group === 'system' ? 'shell__group shell__group--system' : 'shell__group'}
        >
          {GROUP_LABEL[group] && <div className="shell__group-label">{GROUP_LABEL[group]}</div>}
          {ROUTES.filter((r) => r.group === group).map((r) => (
            <a
              key={r.id}
              className="shell__link"
              href={hrefFor(r.id)}
              aria-current={r.id === current ? 'page' : undefined}
              data-route={r.id}
            >
              <span>{routeLabel(r, lang)}</span>
            </a>
          ))}
        </div>
      ))}
    </nav>
  );
}
