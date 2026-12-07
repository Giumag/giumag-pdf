import type { AvailableToolId, ToolId } from '@giumag/shared';
import { lazy, type ComponentType } from 'react';

type WorkspaceProps = { onClose: () => void };
export type WorkspaceToolId = Exclude<AvailableToolId, 'organize'>;

// Module-scope lazy components keep their identity across renders.
// Each import is local and is also eligible for PWA precaching.
const TOOL_WORKSPACES = {
  'merge': lazy(() => import('./components/MergePdfWorkspace').then(module => ({ default: module.MergePdfWorkspace }))),
  'split': lazy(() => import('./components/SplitPdfWorkspace').then(module => ({ default: module.SplitPdfWorkspace }))),
  'crop': lazy(() => import('./components/CropPdfWorkspace').then(module => ({ default: module.CropPdfWorkspace }))),
  'compress': lazy(() => import('./components/CompressPdfWorkspace').then(module => ({ default: module.CompressPdfWorkspace }))),
  'images-to-pdf': lazy(() => import('./components/ImagesToPdfWorkspace').then(module => ({ default: module.ImagesToPdfWorkspace }))),
  'protect': lazy(() => import('./components/ProtectPdfWorkspace').then(module => ({ default: module.ProtectPdfWorkspace }))),
  'unlock': lazy(() => import('./components/UnlockPdfWorkspace').then(module => ({ default: module.UnlockPdfWorkspace }))),
  'ocr': lazy(() => import('./components/OcrPdfWorkspace').then(module => ({ default: module.OcrPdfWorkspace }))),
  'forms': lazy(() => import('./components/FormsPdfWorkspace').then(module => ({ default: module.FormsPdfWorkspace }))),
  'redact': lazy(() => import('./components/RedactPdfWorkspace').then(module => ({ default: module.RedactPdfWorkspace }))),
  'sign-visual': lazy(() => import('./components/VisualSignatureWorkspace').then(module => ({ default: module.VisualSignatureWorkspace }))),
  'repair': lazy(() => import('./components/RepairPdfWorkspace').then(module => ({ default: module.RepairPdfWorkspace }))),
  'compare': lazy(() => import('./components/ComparePdfWorkspace').then(module => ({ default: module.ComparePdfWorkspace }))),
  'metadata': lazy(() => import('./components/MetadataWorkspace').then(module => ({ default: module.MetadataWorkspace }))),
  'watermark': lazy(() => import('./components/WatermarkWorkspace').then(module => ({ default: module.WatermarkWorkspace }))),
  'page-numbers': lazy(() => import('./components/PageNumbersWorkspace').then(module => ({ default: module.PageNumbersWorkspace }))),
  'pdf-to-images': lazy(() => import('./components/PdfToImagesWorkspace').then(module => ({ default: module.PdfToImagesWorkspace }))),
} satisfies Record<WorkspaceToolId, ComponentType<WorkspaceProps>>;

export function isWorkspaceToolId(toolId: ToolId): toolId is WorkspaceToolId {
  return Object.prototype.hasOwnProperty.call(TOOL_WORKSPACES, toolId);
}

export function ToolWorkspace({ toolId, onClose }: WorkspaceProps & { toolId: WorkspaceToolId }) {
  const Workspace = TOOL_WORKSPACES[toolId];
  return <Workspace onClose={onClose} />;
}
