/** DiagramDocument 领域模型入口（ADR-002） */

export * from './types'
export {
  documentSchema,
  deserializeDocument,
  parseDocument,
  safeParseDocument,
  serializeDocument,
} from './schema'
export type { SafeParseResult } from './schema'
export { migrateDocument, migrateRawDocument, SUPPORTED_INPUT_VERSIONS } from './migrate'
export { createFieldId, createId, erModelToDocument } from './er-to-document'
export type { ToDocumentOptions } from './er-to-document'
export {
  addFieldCommand,
  createRemoveFieldCascadeCommand,
  addNodeCommand,
  addRelationCommand,
  applyLayoutCommand,
  createCommandStack,
  moveNodeCommand,
  removeFieldCommand,
  removeNodeCommand,
  removeRelationCommand,
  renameDocumentCommand,
  setEntityCommentCommand,
  setEntityNameCommand,
  setViewportCommand,
  updateField,
  updateFieldCommand,
  updateNode,
} from './commands'
export type { CommandStack, DiagramCommand } from './commands'
