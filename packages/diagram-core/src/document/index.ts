/** DiagramDocument 领域模型入口（R5：v2 语义模型 + 双 notation 视图） */

export * from './types'
export {
  deserializeDocument,
  documentSchema,
  parseLegacyDocument,
  safeParseLegacyDocument,
  serializeDocument,
} from './schema'
export type { LegacySafeParseResult } from './schema'
export { documentV2Schema, migrateV1ToV2, parseDocumentV2, safeParseDocumentV2 } from './schema-v2'
export type {
  AttributeKind,
  ChenLayoutOptions,
  DiagramDocumentV2,
  DiagramSemantic,
  ErDocumentV2,
  GraphDocumentV2,
  ErEntitySemantics,
  ErFieldSemantics,
  ErRelationSemantics,
  ErSemanticModel,
  ErViewStates,
  JunctionPolicy,
  NotationId,
  NotationViewState,
  Participation,
  ViewportState,
} from './semantics'
export { erSemanticOf, graphSemanticOf } from './semantics'
export type { SequenceDocumentV2 } from './semantics'
export * from './sequence'
export {
  addSequenceActivationCommand,
  addSequenceFragmentCommand,
  addSequenceMessageCommand,
  addSequenceParticipantCommand,
  moveSequenceParticipantCommand,
  removeSequenceActivationCommand,
  removeSequenceFragmentCommand,
  removeSequenceMessageCommand,
  removeSequenceParticipantCommand,
  reorderSequenceMessageCommand,
  updateSequenceActivationCommand,
  updateSequenceFragmentCommand,
  updateSequenceMessageCommand,
  updateSequenceParticipantCommand,
} from './commands-sequence'
export { migrateDocument, migrateRawDocument, SUPPORTED_INPUT_VERSIONS } from './migrate'
export * from './graph'
export * from './graph-schema'
export * from './graph-validation'
export {
  createGraphDocument,
  nextGraphId,
  sampleClassDocument,
  sampleFlowchartDocument,
  sampleSequenceDocument,
} from './graph-document'
export type { CreateGraphDocumentOptions } from './graph-document'
export {
  addGraphConnectionCommand,
  addGraphElementCommand,
  removeGraphConnectionCommand,
  removeGraphElementCascadeCommand,
  updateGraphConnectionDataCommand,
  updateGraphElementDataCommand,
  updateGraphSettingsCommand,
} from './commands-graph'
export {
  createFieldId,
  createId,
  erModelToDocument,
  erModelToDocumentLegacy,
} from './er-to-document'
export type { ToDocumentOptions } from './er-to-document'
export {
  addEntityCommand,
  addFieldCommand,
  addRelationCommand,
  applyLayoutCommand,
  createCommandStack,
  createRemoveFieldCascadeCommand,
  moveElementCommand,
  removeEntitySnapshotCommand,
  removeRelationCommand,
  renameDocumentCommand,
  setEntityCommentCommand,
  setEntityNameCommand,
  setEntityWeakCommand,
  setNotationCommand,
  setRelationSemanticsCommand,
  setViewportCommand,
  updateFieldCommand,
} from './commands-v2'
export type {
  CommandStack,
  DiagramCommand,
  ElementMove,
  RelationSemanticsPatch,
} from './commands-v2'
export { positionOf, projectRelational, projectRelationalDocument } from './projection'
export type { RelationalProjection } from './projection'
export { projectChen, foldedJunctionEntityIds, junctionDecisions, chenPositionsFrom } from './chen'
export type {
  ChenAttribute,
  ChenAttributeKind,
  ChenEntity,
  ChenGraph,
  ChenRelationship,
} from './chen'
