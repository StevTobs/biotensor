/**
 * Capabilities shown on the Home Dashboard (BT-04.01.03), in user terms.
 * Each line maps to a feature key of the BT-03 catalog (entitlements.v1.json). Included / not included comes
 * only from the SDK results (`features` / `limits` = status.has() / status.limit()); nothing here looks at the
 * edition name, so a custom Enterprise entitlement shows correctly without code changes.
 */
import type { LicenseStatus } from '../../../shared/ipc';
import { t } from '../i18n';
import { can, limitOf } from './LicenseContext';

export interface CapabilityGroup {
  title: string;
  items: readonly { key: string; label: string }[];
}

export const CAPABILITY_GROUPS: readonly CapabilityGroup[] = [
  {
    get title() {
      return t('งาน AI', 'AI tasks');
    },
    items: [
      { key: 'forge.task.classification', label: 'Classification' },
      { key: 'forge.task.detection', label: 'Object Detection' },
      { key: 'forge.task.segmentation', label: 'Segmentation' },
    ],
  },
  {
    get title() {
      return t('Dataset และ Annotation', 'Dataset and Annotation');
    },
    items: [
      {
        key: 'forge.dataset.quality_analysis',
        get label() {
          return t('ตรวจคุณภาพ Dataset', 'Dataset quality check');
        },
      },
      { key: 'forge.dataset.versioning', label: 'Dataset Versioning' },
      { key: 'forge.annotation.ai_assist', label: 'AI-Assisted Annotation' },
    ],
  },
  {
    get title() {
      return t('Training และ Evaluation', 'Training and Evaluation');
    },
    items: [
      { key: 'forge.training.advanced_mode', label: 'Advanced Mode' },
      { key: 'forge.training.queue', label: 'Training Queue' },
      {
        key: 'forge.eval.compare_models',
        get label() {
          return t('เปรียบเทียบโมเดล', 'Model comparison');
        },
      },
      {
        key: 'forge.eval.live_camera',
        get label() {
          return t('ทดสอบกับกล้องสด', 'Live camera test');
        },
      },
      {
        key: 'forge.eval.pdf_report',
        get label() {
          return t('รายงาน PDF', 'PDF report');
        },
      },
    ],
  },
  {
    title: 'Export',
    items: [
      { key: 'forge.export.onnx', label: 'ONNX' },
      { key: 'forge.export.tensorrt', label: 'TensorRT' },
      { key: 'forge.export.openvino', label: 'OpenVINO' },
      { key: 'forge.export.tflite', label: 'TFLite' },
      { key: 'forge.export.quantization', label: 'Quantization' },
      { key: 'forge.export.hailo', label: 'Hailo' },
    ],
  },
];

export const WORKFLOW_NODES_KEY = 'forge.workflow.max_ai_nodes';

export function workflowNodesText(status: LicenseStatus | null): string {
  if (!can(status, 'forge.workflow.enabled')) return t('ใช้ไม่ได้', 'Not available');
  const n = limitOf(status, WORKFLOW_NODES_KEY);
  if (n === -1) return t('AI Node ไม่จำกัด', 'Unlimited AI Nodes');
  if (n <= 0) return t('ใช้ไม่ได้', 'Not available');
  return t(
    `สูงสุด ${String(n)} AI Node (ไม่นับ Input / Output)`,
    `Up to ${String(n)} AI Nodes (Input / Output not counted)`,
  );
}

/** True when at least one listed capability is not included (offer Contact Sales). */
export function hasLockedCapabilities(status: LicenseStatus | null): boolean {
  return CAPABILITY_GROUPS.some((g) => g.items.some((i) => !can(status, i.key)));
}
