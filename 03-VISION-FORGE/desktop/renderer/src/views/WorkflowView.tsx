/**
 * BT-04.07 Workflow Designer.
 *
 * A workflow is a small graph: one Input (this Project's pictures or a folder), Model nodes (an exported model
 * of this Project, a threshold, a class filter, optionally cropping each object for the next model) and Output
 * nodes (CSV or JSON in the Project's `workflows/runs/`). The engine host checks the graph and runs it; how many
 * AI nodes are allowed comes only from the licence (`forge.workflow.max_ai_nodes`, the Client SDK's
 * check_workflow), never from the edition name. Nothing here leaves the machine.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ExportInfo,
  FlowCheck,
  FlowGraph,
  FlowKind,
  FlowMeasure,
  FlowNode,
  FlowPreviewResult,
  FlowRunResult,
  FlowSummary,
  ForgeError,
  ImageItem,
  JobStatus,
  OpenProjectInfo,
} from '../../../shared/ipc';
import { imageUrl } from '../../../shared/ipc';
import { can, limitOf, type LicenseContextValue } from '../license/LicenseContext';
import { LINKS } from '../license/messages';
import { t, useT } from '../i18n';
import { call, useJob, useLoad, workErrorMessage } from '../work/work';

export const NODE_W = 160;
export const NODE_H = 56;
const CANVAS_W = 1200;
const CANVAS_H = 560;

const KIND_LABEL: Record<FlowKind, () => string> = {
  input: () => t('Input · รูปภาพ', 'Input · Images'),
  model: () => t('Model · AI Node', 'Model · AI Node'),
  output: () => t('Output · บันทึกผล', 'Output · Save results'),
};

/** Problem codes from the host (workflow.problems) as sentences. */
export function problemText(code: string): string {
  const map: Record<string, () => string> = {
    no_input: () => t('ต้องมี Input 1 ตัว', 'Add one Input'),
    many_inputs: () => t('มี Input ได้ตัวเดียว', 'Only one Input is allowed'),
    no_output: () => t('ต้องมี Output อย่างน้อย 1 ตัว', 'Add at least one Output'),
    no_model: () => t('ต้องมี Model อย่างน้อย 1 ตัว', 'Add at least one Model'),
    bad_edge: () => t('มีเส้นเชื่อมไปยัง Node ที่ไม่มีอยู่', 'A connection points to a missing node'),
    out_of_output: () => t('Output ต่อไปยัง Node อื่นไม่ได้', 'An Output cannot connect onward'),
    into_input: () => t('ต่อเข้า Input ไม่ได้', 'Nothing can connect into the Input'),
    needs_one_input: () => t('Node นี้ยังไม่มีเส้นเข้า', 'This node has no incoming connection'),
    too_many_inputs: () => t('Node รับเส้นเข้าได้เส้นเดียว', 'A node takes one incoming connection'),
    dead_end: () => t('ผลของ Node นี้ไม่ได้ไปถึง Output', 'This node does not lead to an Output'),
    cycle: () => t('Workflow วนกลับเป็นวงไม่ได้', 'The workflow cannot loop back'),
    model_missing: () => t('ยังไม่ได้เลือกโมเดล หรือไม่พบโมเดลที่ Export ไว้', 'Pick an exported model'),
    crop_needs_objects: () =>
      t('ครอปได้เฉพาะโมเดล Detection / Segmentation', 'Cropping needs a Detection / Segmentation model'),
  };
  return (map[code] ?? (() => code))();
}

/** A change to a node's settings; undefined removes the setting. */
type ConfigPatch = { [K in keyof FlowNode['config']]?: FlowNode['config'][K] | undefined };

export function patchConfig(config: FlowNode['config'], change: ConfigPatch): FlowNode['config'] {
  const out: Record<string, unknown> = { ...config };
  for (const [k, v] of Object.entries(change)) {
    if (v === undefined) Reflect.deleteProperty(out, k);
    else out[k] = v;
  }
  return out;
}

let counter = 0;
function newId(kind: FlowKind): string {
  counter += 1;
  return `${kind}-${Date.now().toString(36)}-${String(counter)}`;
}

export function newNode(kind: FlowKind, x: number, y: number): FlowNode {
  const config: FlowNode['config'] =
    kind === 'input'
      ? { source: 'project' }
      : kind === 'model'
        ? { threshold: 0.5, crop: false }
        : { format: 'csv' };
  return { id: newId(kind), kind, x, y, config };
}

export function starterGraph(): FlowGraph {
  const input = newNode('input', 24, 200);
  const model = newNode('model', 224, 200);
  const output = newNode('output', 424, 200);
  return {
    nodes: [input, model, output],
    edges: [
      { from: input.id, to: model.id },
      { from: model.id, to: output.id },
    ],
  };
}

const exportList = () => call('export.list', {});
const workflowList = () => call('workflow.list', {});

export function WorkflowView({
  project,
  license,
}: {
  project: OpenProjectInfo;
  license: LicenseContextValue | null;
}) {
  const tr = useT();
  const status = license?.status ?? null;
  const enabled = can(status, 'forge.workflow.enabled');
  const canVersion = can(status, 'forge.workflow.versioning');
  const canDebug = can(status, 'forge.workflow.debug');
  const maxAi = limitOf(status, 'forge.workflow.max_ai_nodes');
  const readOnly = project.read_only || status?.read_only === true;

  const { value: listedExports } = useLoad(exportList);
  const exports: ExportInfo[] = listedExports?.exports ?? [];
  const { value: listedFlows, reload: reloadFlows } = useLoad(workflowList);
  const flows: FlowSummary[] = listedFlows?.workflows ?? [];

  const [graph, setGraph] = useState<FlowGraph>(starterGraph);
  const [name, setName] = useState('');
  const [loaded, setLoaded] = useState<{ name: string; version: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [linkFrom, setLinkFrom] = useState<string | null>(null);
  const [check, setCheck] = useState<FlowCheck | null>(null);
  const [error, setError] = useState<ForgeError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [debug, setDebug] = useState(false);
  const [runJob, setRunJob] = useState<string | null>(null);
  const [previewJob, setPreviewJob] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<number | null>(null);
  const [versions, setVersions] = useState<{ id: number; version: number; updated_at: string }[] | null>(
    null,
  );

  // Check the graph on the host after each change (debounced): problems + the licence's AI-node limit.
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    const timer = setTimeout(() => {
      void call('workflow.validate', { graph }).then((res) => {
        if (stop) return;
        if (res.ok) setCheck(res.value);
        else setError(res.error);
      });
    }, 250);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [graph, enabled]);

  const run = useJob<FlowRunResult>(runJob);
  const preview = useJob<FlowPreviewResult>(previewJob);

  const node = graph.nodes.find((n) => n.id === selected) ?? null;

  const update = useCallback((id: string, change: Partial<FlowNode>) => {
    setGraph((g) => ({ ...g, nodes: g.nodes.map((n) => (n.id === id ? { ...n, ...change } : n)) }));
  }, []);
  const updateConfig = (id: string, change: ConfigPatch) => {
    setGraph((g) => ({
      ...g,
      nodes: g.nodes.map((n) => (n.id === id ? { ...n, config: patchConfig(n.config, change) } : n)),
    }));
  };

  const addNode = (kind: FlowKind, x?: number, y?: number) => {
    const n = newNode(kind, x ?? 40 + (graph.nodes.length % 5) * 60, y ?? 40 + (graph.nodes.length % 6) * 70);
    setGraph((g) => ({ ...g, nodes: [...g.nodes, n] }));
    setSelected(n.id);
  };

  const removeNode = (id: string) => {
    setGraph((g) => ({
      nodes: g.nodes.filter((n) => n.id !== id),
      edges: g.edges.filter((e) => e.from !== id && e.to !== id),
    }));
    setSelected(null);
  };

  const connect = (to: string) => {
    if (!linkFrom || linkFrom === to) {
      setLinkFrom(null);
      return;
    }
    const from = linkFrom;
    setGraph((g) =>
      g.edges.some((e) => e.from === from && e.to === to) ? g : { ...g, edges: [...g.edges, { from, to }] },
    );
    setLinkFrom(null);
  };

  const removeEdge = (from: string, to: string) => {
    setGraph((g) => ({ ...g, edges: g.edges.filter((e) => !(e.from === from && e.to === to)) }));
  };

  const save = async (asNew: boolean) => {
    setError(null);
    setNotice(null);
    const res = await call('workflow.save', {
      name: name.trim(),
      graph,
      ...(asNew ? { new_version: true } : {}),
    });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setLoaded({ name: res.value.name, version: res.value.version });
    setNotice(
      tr(`บันทึกแล้ว (เวอร์ชัน ${String(res.value.version)})`, `Saved (version ${String(res.value.version)})`),
    );
    reloadFlows();
  };

  const open = async (id: number) => {
    setError(null);
    const res = await call('workflow.get', { id });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setGraph(res.value.graph);
    setName(res.value.name);
    setLoaded({ name: res.value.name, version: res.value.version });
    setSelected(null);
    setVersions(null);
  };

  const showVersions = async (flowName: string) => {
    const res = await call('workflow.versions', { name: flowName });
    if (res.ok) setVersions(res.value.versions);
    else setError(res.error);
  };

  const remove = async (flowName: string) => {
    const res = await call('workflow.delete', { name: flowName });
    if (!res.ok) setError(res.error);
    else {
      if (loaded?.name === flowName) setLoaded(null);
      reloadFlows();
    }
  };

  const runOnProject = async () => {
    setError(null);
    const res = await call('workflow.run', {
      graph,
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(canDebug && debug ? { debug: true } : {}),
    });
    if (res.ok) setRunJob(res.value.job_id);
    else setError(res.error);
  };

  const runOnFolder = async () => {
    setError(null);
    const res = await window.forge?.work.runWorkflowOnFolder({
      graph,
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(canDebug && debug ? { debug: true } : {}),
    });
    if (!res) return;
    if (res.ok) setRunJob(res.value.job_id);
    else setError(res.error);
  };

  const runPreview = async (imageId: number) => {
    setError(null);
    setPreviewImage(imageId);
    const res = await call('workflow.preview', { graph, image_id: imageId });
    if (res.ok) setPreviewJob(res.value.job_id);
    else setError(res.error);
  };

  if (!enabled) {
    return (
      <div className="work workflow" data-testid="workflow-view">
        <div className="bt-alert bt-alert--warning" role="status" data-testid="workflow-locked">
          {tr('สิทธิ์ใช้งานของคุณไม่รวม Workflow Designer', 'Your License does not include the Workflow Designer')}{' '}
          <button
            type="button"
            className="bt-btn bt-btn--ghost bt-btn--sm"
            onClick={() => void window.forge?.shell.openExternal(LINKS.contactSales)}
          >
            {tr('ติดต่อฝ่ายขาย', 'Contact Sales')}
          </button>
        </div>
      </div>
    );
  }

  const ai = check?.ai_nodes;
  const overLimit = ai ? !ai.ok : false;
  const problems = check?.problems ?? [];
  const nodeProblems = new Set(problems.map((p) => p.node).filter(Boolean));
  const running = run !== null && run.status === 'running';

  return (
    <div className="work workflow" data-testid="workflow-view">
      {readOnly && (
        <div className="bt-alert bt-alert--warning" role="status">
          {tr(
            'Project นี้เปิดแบบอ่านอย่างเดียว บันทึก Workflow ไม่ได้',
            'This Project is read-only; workflows cannot be saved',
          )}
        </div>
      )}
      {error && (
        <div className="bt-alert bt-alert--danger" role="alert" data-testid="workflow-error">
          {workErrorMessage(error)}
        </div>
      )}
      {notice && (
        <div className="bt-alert bt-alert--success" role="status" data-testid="workflow-notice">
          {notice}
        </div>
      )}

      <div className="work__toolbar workflow__toolbar">
        <label>
          {tr('ชื่อ Workflow', 'Workflow name')}{' '}
          <input
            className="bt-input"
            data-testid="workflow-name"
            value={name}
            maxLength={80}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </label>
        <button
          type="button"
          className="bt-btn bt-btn--primary"
          data-testid="workflow-save"
          disabled={readOnly || !name.trim()}
          onClick={() => void save(false)}
        >
          {tr('บันทึก', 'Save')}
        </button>
        {canVersion && (
          <button
            type="button"
            className="bt-btn"
            data-testid="workflow-save-version"
            disabled={readOnly || !name.trim()}
            onClick={() => void save(true)}
          >
            {tr('บันทึกเป็นเวอร์ชันใหม่', 'Save as new version')}
          </button>
        )}
        {loaded && (
          <span className="bt-badge" data-testid="workflow-loaded">
            {loaded.name} · v{loaded.version}
          </span>
        )}
        <span
          className={`bt-badge ${overLimit ? 'bt-badge--danger' : 'bt-badge--info'}`}
          data-testid="workflow-ai-nodes"
          title={tr('Input และ Output ไม่นับเป็น AI Node', 'Input and Output are not counted as AI nodes')}
        >
          AI Node {String(ai?.used ?? graph.nodes.filter((n) => n.kind === 'model').length)} /{' '}
          {maxAi < 0 ? tr('ไม่จำกัด', 'unlimited') : String(ai?.allowed ?? maxAi)}
        </span>
      </div>

      {overLimit && (
        <div className="bt-alert bt-alert--warning" role="alert" data-testid="workflow-limit">
          {tr(
            `สิทธิ์ของคุณใช้ AI Node ได้ ${String(ai?.allowed ?? maxAi)} ตัวต่อ Workflow (ตอนนี้ ${String(ai?.used ?? '?')} ตัว) ลบ Model บางตัว หรืออัปเกรดสิทธิ์`,
            `Your License allows ${String(ai?.allowed ?? maxAi)} AI nodes per workflow (this one has ${String(ai?.used ?? '?')}). Remove a Model or upgrade.`,
          )}{' '}
          <button
            type="button"
            className="bt-btn bt-btn--ghost bt-btn--sm"
            onClick={() => void window.forge?.shell.openExternal(LINKS.contactSales)}
          >
            {tr('ติดต่อฝ่ายขาย', 'Contact Sales')}
          </button>
        </div>
      )}

      <div className="workflow__layout">
        <aside className="bt-card workflow__palette" aria-label={tr('ชิ้นส่วน Workflow', 'Workflow parts')}>
          <h2 className="bt-h4">{tr('เพิ่ม Node', 'Add a node')}</h2>
          {(['input', 'model', 'output'] as FlowKind[]).map((kind) => (
            <button
              key={kind}
              type="button"
              draggable
              className={`bt-btn workflow__part workflow__part--${kind}`}
              data-testid={`workflow-add-${kind}`}
              onDragStart={(e) => {
                e.dataTransfer.setData('application/x-bt-flow', kind);
              }}
              onClick={() => {
                addNode(kind);
              }}
            >
              {KIND_LABEL[kind]()}
            </button>
          ))}
          <p className="bt-caption">
            {tr(
              'ลากชิ้นส่วนลงพื้นที่ หรือกดเพื่อเพิ่ม · กดจุด ● ด้านขวาของ Node แล้วกดจุดด้านซ้ายของอีก Node เพื่อเชื่อม',
              'Drag a part onto the canvas or click it · click the ● on the right of a node, then the left dot of another node to connect',
            )}
          </p>

          <h2 className="bt-h4">{tr('Workflow ที่บันทึกไว้', 'Saved workflows')}</h2>
          {flows.length === 0 ? (
            <p className="bt-caption">{tr('ยังไม่มี', 'None yet')}</p>
          ) : (
            <ul className="workflow__saved" data-testid="workflow-list">
              {flows.map((f) => (
                <li key={f.id}>
                  <button
                    type="button"
                    className="bt-btn bt-btn--ghost bt-btn--sm"
                    onClick={() => void open(f.id)}
                  >
                    {f.name} · v{f.version}
                  </button>
                  {f.versions > 1 && (
                    <button
                      type="button"
                      className="bt-btn bt-btn--ghost bt-btn--sm"
                      onClick={() => void showVersions(f.name)}
                    >
                      {tr(`${String(f.versions)} เวอร์ชัน`, `${String(f.versions)} versions`)}
                    </button>
                  )}
                  {!readOnly && (
                    <button
                      type="button"
                      className="bt-btn bt-btn--ghost bt-btn--sm"
                      aria-label={tr(`ลบ ${f.name}`, `Delete ${f.name}`)}
                      onClick={() => void remove(f.name)}
                    >
                      ✕
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {versions && (
            <ul className="workflow__versions" data-testid="workflow-versions">
              {versions.map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    className="bt-btn bt-btn--ghost bt-btn--sm"
                    onClick={() => void open(v.id)}
                  >
                    v{v.version} · {new Date(v.updated_at).toLocaleString()}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <Canvas
          graph={graph}
          selected={selected}
          linkFrom={linkFrom}
          problemNodes={nodeProblems}
          onSelect={setSelected}
          onMove={(id, x, y) => {
            update(id, { x, y });
          }}
          onDropPart={(kind, x, y) => {
            addNode(kind, x, y);
          }}
          onStartLink={setLinkFrom}
          onFinishLink={connect}
          onRemoveEdge={removeEdge}
        />

        <aside className="bt-card workflow__config" aria-label={tr('ตั้งค่า Node', 'Node settings')}>
          {node ? (
            <NodeConfig
              node={node}
              exports={exports}
              onChange={(c) => {
                updateConfig(node.id, c);
              }}
              onRemove={() => {
                removeNode(node.id);
              }}
            />
          ) : (
            <p className="bt-caption">{tr('เลือก Node เพื่อตั้งค่า', 'Select a node to set it up')}</p>
          )}
        </aside>
      </div>

      {problems.length > 0 && (
        <ul className="workflow__problems" data-testid="workflow-problems">
          {problems.map((p, i) => (
            <li key={`${p.code}-${String(i)}`}>
              <button
                type="button"
                className="bt-btn bt-btn--ghost bt-btn--sm"
                disabled={!p.node}
                onClick={() => {
                  if (p.node) setSelected(p.node);
                }}
              >
                ⚠ {problemText(p.code)}
              </button>
            </li>
          ))}
        </ul>
      )}

      <section className="bt-card" aria-labelledby="workflow-run-title">
        <h2 id="workflow-run-title" className="bt-h3">
          {tr('ทดสอบและรัน', 'Test and run')}
        </h2>
        <div className="work__toolbar">
          <PreviewPicker disabled={!check?.valid} onPick={(id) => void runPreview(id)} />
          <button
            type="button"
            className="bt-btn bt-btn--primary"
            data-testid="workflow-run"
            disabled={!check?.valid || running || readOnly}
            onClick={() => void runOnProject()}
          >
            {tr('รันกับรูปใน Project', 'Run on Project images')}
          </button>
          <button
            type="button"
            className="bt-btn"
            data-testid="workflow-run-folder"
            disabled={!check?.valid || running || readOnly}
            onClick={() => void runOnFolder()}
          >
            {tr('รันกับโฟลเดอร์…', 'Run on a folder…')}
          </button>
          {canDebug && (
            <label>
              <input
                type="checkbox"
                data-testid="workflow-debug"
                checked={debug}
                onChange={(e) => {
                  setDebug(e.target.checked);
                }}
              />{' '}
              {tr('Debug (เก็บผลทีละ Node)', 'Debug (keep per-node results)')}
            </label>
          )}
          {running && (
            <button
              type="button"
              className="bt-btn bt-btn--ghost"
              onClick={() => void call('job.cancel', { id: run.id })}
            >
              {tr('ยกเลิก', 'Cancel')}
            </button>
          )}
        </div>
        {run && (
          <RunStatus job={run.status} progress={run.progress} result={run.result} error={run.error ?? null} />
        )}
        {preview && previewImage !== null && (
          <PreviewResult
            projectId={project.id}
            imageId={previewImage}
            status={preview.status}
            result={preview.result}
            error={preview.error ?? null}
          />
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- canvas

function Canvas({
  graph,
  selected,
  linkFrom,
  problemNodes,
  onSelect,
  onMove,
  onDropPart,
  onStartLink,
  onFinishLink,
  onRemoveEdge,
}: {
  graph: FlowGraph;
  selected: string | null;
  linkFrom: string | null;
  problemNodes: Set<string | null | undefined>;
  onSelect: (id: string | null) => void;
  onMove: (id: string, x: number, y: number) => void;
  onDropPart: (kind: FlowKind, x: number, y: number) => void;
  onStartLink: (id: string | null) => void;
  onFinishLink: (id: string) => void;
  onRemoveEdge: (from: string, to: string) => void;
}) {
  const tr = useT();
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);

  const point = (clientX: number, clientY: number) => {
    const r = ref.current?.getBoundingClientRect();
    const sx = ref.current?.scrollLeft ?? 0;
    const sy = ref.current?.scrollTop ?? 0;
    return { x: clientX - (r?.left ?? 0) + sx, y: clientY - (r?.top ?? 0) + sy };
  };
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max, Math.round(v)));

  return (
    <div
      ref={ref}
      className="workflow__canvas"
      data-testid="workflow-canvas"
      role="application"
      aria-label={tr('พื้นที่ออกแบบ Workflow', 'Workflow canvas')}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-bt-flow')) e.preventDefault();
      }}
      onDrop={(e) => {
        const kind = e.dataTransfer.getData('application/x-bt-flow');
        if (kind !== 'input' && kind !== 'model' && kind !== 'output') return;
        e.preventDefault();
        const p = point(e.clientX, e.clientY);
        onDropPart(
          kind,
          clamp(p.x - NODE_W / 2, CANVAS_W - NODE_W),
          clamp(p.y - NODE_H / 2, CANVAS_H - NODE_H),
        );
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const p = point(e.clientX, e.clientY);
        onMove(d.id, clamp(p.x - d.dx, CANVAS_W - NODE_W), clamp(p.y - d.dy, CANVAS_H - NODE_H));
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerDown={(e) => {
        if (e.target === ref.current) {
          onSelect(null);
          onStartLink(null);
        }
      }}
    >
      <svg className="workflow__edges" width={CANVAS_W} height={CANVAS_H} aria-hidden="true">
        {graph.edges.map((e) => {
          const a = byId.get(e.from);
          const b = byId.get(e.to);
          if (!a || !b) return null;
          const x1 = a.x + NODE_W;
          const y1 = a.y + NODE_H / 2;
          const x2 = b.x;
          const y2 = b.y + NODE_H / 2;
          const mid = (x1 + x2) / 2;
          return (
            <path
              key={`${e.from}>${e.to}`}
              d={`M${String(x1)},${String(y1)} C${String(mid)},${String(y1)} ${String(mid)},${String(y2)} ${String(x2)},${String(y2)}`}
              className="workflow__edge"
            />
          );
        })}
      </svg>
      {graph.edges.map((e) => {
        const a = byId.get(e.from);
        const b = byId.get(e.to);
        if (!a || !b) return null;
        return (
          <button
            key={`x-${e.from}>${e.to}`}
            type="button"
            className="workflow__edge-remove"
            style={{ left: (a.x + NODE_W + b.x) / 2 - 9, top: (a.y + b.y + NODE_H) / 2 - 9 }}
            aria-label={tr('ลบเส้นเชื่อม', 'Remove connection')}
            data-testid={`workflow-edge-${e.from}-${e.to}`}
            onClick={() => {
              onRemoveEdge(e.from, e.to);
            }}
          >
            ×
          </button>
        );
      })}
      {graph.nodes.map((n) => (
        <div
          key={n.id}
          className={[
            'workflow__node',
            `workflow__node--${n.kind}`,
            selected === n.id ? 'is-selected' : '',
            problemNodes.has(n.id) ? 'has-problem' : '',
          ].join(' ')}
          style={{ left: n.x, top: n.y, width: NODE_W, height: NODE_H }}
          data-testid={`workflow-node-${n.kind}`}
          data-node={n.id}
        >
          {n.kind !== 'input' && (
            <button
              type="button"
              className={`workflow__port workflow__port--in ${linkFrom ? 'is-ready' : ''}`}
              aria-label={tr('จุดรับเส้นเชื่อม', 'Connection in')}
              data-testid="workflow-port-in"
              onClick={() => {
                onFinishLink(n.id);
              }}
            />
          )}
          <button
            type="button"
            className="workflow__node-body"
            onPointerDown={(e) => {
              const p = point(e.clientX, e.clientY);
              drag.current = { id: n.id, dx: p.x - n.x, dy: p.y - n.y };
              onSelect(n.id);
            }}
            onClick={() => {
              onSelect(n.id);
            }}
          >
            <strong>{KIND_LABEL[n.kind]()}</strong>
            <span className="bt-caption" title={nodeSummary(n)}>
              {nodeSummary(n)}
            </span>
          </button>
          {n.kind !== 'output' && (
            <button
              type="button"
              className={`workflow__port workflow__port--out ${linkFrom === n.id ? 'is-active' : ''}`}
              aria-label={tr('ลากเส้นเชื่อมจาก Node นี้', 'Connect from this node')}
              aria-pressed={linkFrom === n.id}
              data-testid="workflow-port-out"
              onClick={() => {
                onStartLink(linkFrom === n.id ? null : n.id);
              }}
            />
          )}
        </div>
      ))}
    </div>
  );
}

function nodeSummary(n: FlowNode): string {
  if (n.kind === 'input')
    return n.config.source === 'folder' ? t('โฟลเดอร์', 'Folder') : t('รูปใน Project', 'Project images');
  if (n.kind === 'output')
    return (n.config.format ?? 'csv').toUpperCase() + (n.config.label ? ` · ${n.config.label}` : '');
  const parts = [n.config.export ?? t('ยังไม่เลือกโมเดล', 'no model')];
  parts.push(`≥ ${String(Math.round((n.config.threshold ?? 0.5) * 100))}%`);
  if (n.config.crop) parts.push(t('ครอป', 'crop'));
  return parts.join(' · ');
}

// ---------------------------------------------------------------- node settings

function NodeConfig({
  node,
  exports,
  onChange,
  onRemove,
}: {
  node: FlowNode;
  exports: ExportInfo[];
  onChange: (c: ConfigPatch) => void;
  onRemove: () => void;
}) {
  const tr = useT();
  const picked = exports.find((e) => e.name === node.config.export);
  return (
    <div className="workflow__form" data-testid="workflow-config">
      <h2 className="bt-h4">{KIND_LABEL[node.kind]()}</h2>
      {node.kind === 'input' && (
        <label>
          {tr('รูปจาก', 'Images from')}
          <select
            className="bt-input"
            value={node.config.source ?? 'project'}
            onChange={(e) => {
              onChange({ source: e.target.value === 'folder' ? 'folder' : 'project' });
            }}
          >
            <option value="project">{tr('รูปใน Project', 'Project images')}</option>
            <option value="folder">{tr('โฟลเดอร์ (เลือกตอนรัน)', 'A folder (chosen when running)')}</option>
          </select>
        </label>
      )}
      {node.kind === 'model' && (
        <>
          <label>
            {tr('โมเดลที่ Export ไว้', 'Exported model')}
            <select
              className="bt-input"
              data-testid="workflow-model-select"
              value={node.config.export ?? ''}
              onChange={(e) => {
                onChange(e.target.value ? { export: e.target.value } : { export: undefined });
              }}
            >
              <option value="">{tr('— เลือก —', '— choose —')}</option>
              {exports.map((e) => (
                <option key={e.name} value={e.name}>
                  {e.name}
                </option>
              ))}
            </select>
          </label>
          {exports.length === 0 && (
            <p className="bt-caption">
              {tr('ยังไม่มีโมเดลที่ Export ไว้ (ไปที่หน้า Export)', 'No exported model yet (see Export)')}
            </p>
          )}
          <label>
            {tr('ความมั่นใจขั้นต่ำ', 'Minimum confidence')}{' '}
            {String(Math.round((node.config.threshold ?? 0.5) * 100))}%
            <input
              type="range"
              min={5}
              max={99}
              value={Math.round((node.config.threshold ?? 0.5) * 100)}
              onChange={(e) => {
                onChange({ threshold: Number(e.target.value) / 100 });
              }}
            />
          </label>
          <label>
            {tr('เฉพาะ Class (คั่นด้วย ,  เว้นว่าง = ทุก Class)', 'Only Classes (comma separated, empty = all)')}
            <input
              className="bt-input"
              value={(node.config.classes ?? []).join(', ')}
              onChange={(e) => {
                const classes = e.target.value
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .slice(0, 100);
                onChange({ classes: classes.length ? classes : undefined });
              }}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={node.config.crop === true}
              disabled={picked ? picked.task === 'classification' : false}
              onChange={(e) => {
                onChange({ crop: e.target.checked });
              }}
            />{' '}
            {tr('ครอปแต่ละวัตถุส่งต่อให้ Node ถัดไป', 'Crop each object for the next node')}
          </label>
        </>
      )}
      {node.kind === 'output' && (
        <>
          <label>
            {tr('รูปแบบไฟล์', 'File format')}
            <select
              className="bt-input"
              value={node.config.format ?? 'csv'}
              onChange={(e) => {
                onChange({ format: e.target.value === 'json' ? 'json' : 'csv' });
              }}
            >
              <option value="csv">CSV</option>
              <option value="json">JSON</option>
            </select>
          </label>
          <label>
            {tr('ชื่อ (ไม่บังคับ)', 'Label (optional)')}
            <input
              className="bt-input"
              maxLength={40}
              value={node.config.label ?? ''}
              onChange={(e) => {
                onChange({ label: e.target.value || undefined });
              }}
            />
          </label>
        </>
      )}
      <button
        type="button"
        className="bt-btn bt-btn--ghost"
        data-testid="workflow-remove-node"
        onClick={onRemove}
      >
        {tr('ลบ Node นี้', 'Remove this node')}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- run / preview

function PreviewPicker({ disabled, onPick }: { disabled: boolean; onPick: (id: number) => void }) {
  const tr = useT();
  const load = useCallback(() => call('dataset.list', { offset: 0, limit: 24, filter: 'all' }), []);
  const { value } = useLoad(load);
  const items: ImageItem[] = value?.items ?? [];
  const [id, setId] = useState<number | ''>('');
  return (
    <span className="workflow__preview-pick">
      <select
        className="bt-input"
        data-testid="workflow-preview-image"
        value={id}
        onChange={(e) => {
          setId(e.target.value ? Number(e.target.value) : '');
        }}
      >
        <option value="">{tr('— รูปตัวอย่างจาก Dataset —', '— a Dataset image —')}</option>
        {items.map((i) => (
          <option key={i.id} value={i.id}>
            #{i.id} ({i.width}×{i.height})
          </option>
        ))}
      </select>
      <button
        type="button"
        className="bt-btn"
        data-testid="workflow-preview"
        disabled={disabled || id === ''}
        onClick={() => {
          if (id !== '') onPick(id);
        }}
      >
        {tr('ทดลองกับรูปนี้', 'Try on this image')}
      </button>
    </span>
  );
}

function RunStatus({
  job,
  progress,
  result,
  error,
}: {
  job: JobStatus;
  progress: number;
  result: FlowRunResult | null;
  error: ForgeError | null;
}) {
  const tr = useT();
  if (job === 'failed' && error)
    return (
      <div className="bt-alert bt-alert--danger" role="alert">
        {workErrorMessage(error)}
      </div>
    );
  if (job === 'cancelled') return <p className="bt-caption">{tr('ยกเลิกแล้ว', 'Cancelled')}</p>;
  if (job !== 'completed' || !result)
    return (
      <p className="bt-caption" data-testid="workflow-running">
        {tr('กำลังรัน…', 'Running…')} {String(Math.round(progress * 100))}%
      </p>
    );
  return (
    <div className="workflow__result" data-testid="workflow-result">
      <p>
        {tr(
          `ประมวลผล ${String(result.images)} รูปแล้ว · บันทึกไว้ที่ ${result.folder}`,
          `Processed ${String(result.images)} images · saved in ${result.folder}`,
        )}
      </p>
      <TraceTable trace={result.trace} />
      {Object.entries(result.measures ?? {}).map(([node, m]) => (
        <MeasureTable key={node} measure={m} />
      ))}
      {Object.keys(result.counts).length > 0 && (
        <p className="bt-caption">
          {Object.entries(result.counts)
            .map(([k, v]) => `${k}: ${String(v)}`)
            .join(' · ')}
        </p>
      )}
    </div>
  );
}

function TraceTable({ trace }: { trace: FlowRunResult['trace'] }) {
  const tr = useT();
  return (
    <table className="bt-table" data-testid="workflow-trace">
      <thead>
        <tr>
          <th>Node</th>
          <th>{tr('เข้า', 'In')}</th>
          <th>{tr('ออก', 'Out')}</th>
          <th>ms</th>
          <th>{tr('ผิดพลาด', 'Errors')}</th>
        </tr>
      </thead>
      <tbody>
        {trace.map((r) => (
          <tr key={r.node}>
            <td>{KIND_LABEL[r.kind]()}</td>
            <td>{r.in}</td>
            <td>{r.out}</td>
            <td>{Math.round(r.ms)}</td>
            <td>{r.errors ?? 0}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** BT-04.06.18 Quantitative Image Analysis: counts, area and confidence per class (from the host). */
export function MeasureTable({ measure }: { measure: FlowMeasure }) {
  const tr = useT();
  const num = (v: number | null, digits = 1) =>
    v === null ? '—' : v.toLocaleString(undefined, { maximumFractionDigits: digits });
  return (
    <div className="workflow__measure" data-testid="workflow-measure">
      <h3 className="bt-h4">{tr('ผลเชิงตัวเลข', 'Quantitative results')}</h3>
      <p className="bt-caption">
        {tr(
          `${String(measure.images)} รูป · พบผล ${String(measure.images_with_results)} รูป · พื้นที่เป็นพิกเซลของรูปต้นฉบับ (จาก Mask เมื่อเป็นโมเดล Segmentation ไม่เช่นนั้นจากกรอบ)`,
          `${String(measure.images)} images · ${String(measure.images_with_results)} with results · area in pixels of the original picture (from the mask for Segmentation models, else from the box)`,
        )}
      </p>
      {measure.classes.length > 0 && (
        <table className="bt-table">
          <thead>
            <tr>
              <th>Class</th>
              <th>{tr('จำนวน', 'Count')}</th>
              <th>{tr('จำนวนรูป', 'Images')}</th>
              <th>{tr('พื้นที่ต่ำสุด', 'Area min')}</th>
              <th>{tr('พื้นที่เฉลี่ย', 'Area mean')}</th>
              <th>{tr('พื้นที่สูงสุด', 'Area max')}</th>
              <th>{tr('ความมั่นใจเฉลี่ย', 'Mean confidence')}</th>
            </tr>
          </thead>
          <tbody>
            {measure.classes.map((c) => (
              <tr key={c.class}>
                <td>{c.class}</td>
                <td>{c.count}</td>
                <td>{c.images}</td>
                <td>{num(c.area_min)}</td>
                <td>{num(c.area_mean)}</td>
                <td>{num(c.area_max)}</td>
                <td>{c.mean_score === null ? '—' : `${String(Math.round(c.mean_score * 100))}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {measure.rows.length > 0 && (
        <details>
          <summary>{tr('รายรูป', 'Per image')}</summary>
          <table className="bt-table">
            <thead>
              <tr>
                <th>{tr('รูป', 'Image')}</th>
                <th>{tr('วัตถุ', 'Objects')}</th>
                <th>Class</th>
                <th>{tr('พื้นที่ (px)', 'Area (px)')}</th>
                <th>{tr('พื้นที่ (%)', 'Area (%)')}</th>
              </tr>
            </thead>
            <tbody>
              {measure.rows.map((r, i) => (
                <tr key={`${r.image}-${String(i)}`}>
                  <td>{r.image}</td>
                  <td>{r.objects}</td>
                  <td>
                    {Object.entries(r.counts)
                      .map(([k, v]) => `${k} ${String(v)}`)
                      .join(', ') || '—'}
                  </td>
                  <td>{num(r.area_px)}</td>
                  <td>{num(r.area_percent, 3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}

function PreviewResult({
  projectId,
  imageId,
  status,
  result,
  error,
}: {
  projectId: string;
  imageId: number;
  status: JobStatus;
  result: FlowPreviewResult | null;
  error: ForgeError | null;
}) {
  const tr = useT();
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  if (status === 'failed' && error)
    return (
      <div className="bt-alert bt-alert--danger" role="alert">
        {workErrorMessage(error)}
      </div>
    );
  if (status !== 'completed' || !result) return <p className="bt-caption">{tr('กำลังทดลอง…', 'Trying…')}</p>;
  const records = Object.values(result.outputs).flat();
  const boxes = records.flatMap((r) => r.results.filter((x) => x.box));
  const labels = records.flatMap((r) => r.results.filter((x) => !x.box));
  return (
    <div className="workflow__preview" data-testid="workflow-preview-result">
      <div className="workflow__preview-image">
        <img
          src={imageUrl(projectId, imageId, 'full')}
          alt={tr('รูปที่ใช้ทดลอง', 'Preview image')}
          onLoad={(e) => {
            setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
          }}
        />
        {size && (
          <svg
            viewBox={`0 0 ${String(size.w)} ${String(size.h)}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {boxes.map((b, i) => {
              const [x1, y1, w, h] = b.box ?? [0, 0, 0, 0];
              return (
                <g key={i}>
                  <rect x={x1} y={y1} width={w} height={h} className="workflow__box" />
                  <text x={x1 + 4} y={y1 + 16} className="workflow__box-label">
                    {b.class} {Math.round(b.score * 100)}%
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>
      <div>
        {labels.length > 0 && (
          <ul data-testid="workflow-preview-labels">
            {labels.map((l, i) => (
              <li key={i}>
                {l.class ?? tr('ไม่แน่ใจ', 'uncertain')} · {Math.round(l.score * 100)}%
              </li>
            ))}
          </ul>
        )}
        {records.length === 0 && (
          <p className="bt-caption">{tr('ไม่มีผลผ่านเกณฑ์', 'No result passed the threshold')}</p>
        )}
        {Object.entries(result.measures ?? {}).map(([node, m]) => (
          <MeasureTable key={node} measure={m} />
        ))}
        <TraceTable trace={result.trace} />
      </div>
    </div>
  );
}
