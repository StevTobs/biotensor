/**
 * Capabilities shown on the Home Dashboard (BT-04.01.03), in user terms.
 * Each line maps to a feature key of the BT-03 catalog (entitlements.v1.json). Included / not included comes
 * only from the SDK results (`features` / `limits` = status.has() / status.limit()); nothing here looks at the
 * edition name, so a custom Enterprise entitlement shows correctly without code changes.
 */
import type { LicenseStatus } from '../../../shared/ipc';
import { can, limitOf } from './LicenseContext';

export interface CapabilityGroup {
  title: string;
  items: readonly { key: string; label: string }[];
}

export const CAPABILITY_GROUPS: readonly CapabilityGroup[] = [
  {
    title: 'งาน AI',
    items: [
      { key: 'forge.task.classification', label: 'Classification' },
      { key: 'forge.task.detection', label: 'Object Detection' },
      { key: 'forge.task.segmentation', label: 'Segmentation' },
    ],
  },
  {
    title: 'Dataset และ Annotation',
    items: [
      { key: 'forge.dataset.quality_analysis', label: 'ตรวจคุณภาพ Dataset' },
      { key: 'forge.dataset.versioning', label: 'Dataset Versioning' },
      { key: 'forge.annotation.ai_assist', label: 'AI-Assisted Annotation' },
    ],
  },
  {
    title: 'Training และ Evaluation',
    items: [
      { key: 'forge.training.advanced_mode', label: 'Advanced Mode' },
      { key: 'forge.training.queue', label: 'Training Queue' },
      { key: 'forge.eval.compare_models', label: 'เปรียบเทียบโมเดล' },
      { key: 'forge.eval.live_camera', label: 'ทดสอบกับกล้องสด' },
      { key: 'forge.eval.pdf_report', label: 'รายงาน PDF' },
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
  if (!can(status, 'forge.workflow.enabled')) return 'ใช้ไม่ได้';
  const n = limitOf(status, WORKFLOW_NODES_KEY);
  if (n === -1) return 'AI Node ไม่จำกัด';
  if (n <= 0) return 'ใช้ไม่ได้';
  return `สูงสุด ${String(n)} AI Node (ไม่นับ Input / Output)`;
}

/** True when at least one listed capability is not included (offer Contact Sales). */
export function hasLockedCapabilities(status: LicenseStatus | null): boolean {
  return CAPABILITY_GROUPS.some((g) => g.items.some((i) => !can(status, i.key)));
}
