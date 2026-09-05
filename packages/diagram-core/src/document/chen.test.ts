import { describe, expect, it } from 'vitest'
import { erSemanticOf } from './semantics'

import { parseSqlToErModel } from '../sql'

import { erModelToDocument } from './er-to-document'
import { parseDocumentV2 } from './schema-v2'
import { foldedJunctionEntityIds, junctionDecisions, projectChen } from './chen'
import {
  setEntityWeakCommand,
  setRelationSemanticsCommand,
  createCommandStack,
  moveElementCommand,
  setNotationCommand,
} from './commands-v2'
import { positionOf } from './projection'

/** R7 Chen 投影：关联表折叠、属性种类、弱实体、关系属性、端点标签、语义编辑联动 */

function doc(sql: string) {
  return parseDocumentV2(erModelToDocument(parseSqlToErModel(sql).model))
}

describe('基础投影（Department–Employee 1:N）', () => {
  const document = doc(`
    CREATE TABLE dept (id BIGINT PRIMARY KEY, name VARCHAR(40));
    CREATE TABLE emp (
      id BIGINT PRIMARY KEY,
      name VARCHAR(40),
      dept_id BIGINT NOT NULL,
      FOREIGN KEY (dept_id) REFERENCES dept (id)
    );
  `)
  const graph = projectChen(document)

  it('实体与普通属性', () => {
    expect(graph.entities.map((entity) => entity.name).sort()).toEqual(['dept', 'emp'])
    const emp = graph.entities.find((entity) => entity.name === 'emp')
    expect(emp?.weak).toBe(false)
    const attrs = graph.attributes.filter((attribute) => attribute.ownerElementId === emp?.id)
    expect(attrs).toHaveLength(3)
  })

  it('PK → key attribute', () => {
    const keyAttrs = graph.attributes.filter((attribute) => attribute.kind === 'key')
    expect(keyAttrs).toHaveLength(2)
    expect(keyAttrs.map((attribute) => attribute.name)).toEqual(['id', 'id'])
  })

  it('FK 关系 → 菱形 + 端点基数标签（total 子端 / partial 父端）', () => {
    expect(graph.relationships).toHaveLength(1)
    const relation = graph.relationships[0]
    expect(relation?.source).toMatchObject({
      entityId: 'entity-emp',
      participation: 'total',
      label: 'N',
    })
    expect(relation?.target).toMatchObject({
      entityId: 'entity-dept',
      participation: 'partial',
      label: '0..1',
    })
  })
})

describe('关联表折叠（Student–Course M:N）', () => {
  const document = doc(`
    CREATE TABLE student (id BIGINT PRIMARY KEY, name VARCHAR(40));
    CREATE TABLE course (id BIGINT PRIMARY KEY, title VARCHAR(80));
    CREATE TABLE enrollment (
      student_id BIGINT NOT NULL,
      course_id BIGINT NOT NULL,
      score DECIMAL(5,2),
      PRIMARY KEY (student_id, course_id),
      FOREIGN KEY (student_id) REFERENCES student (id),
      FOREIGN KEY (course_id) REFERENCES course (id)
    );
  `)
  const graph = projectChen(document)

  it('enrollment 折叠为 M:N 关系，score 成为关系属性', () => {
    expect(graph.entities.map((entity) => entity.name).sort()).toEqual(['course', 'student'])
    expect(graph.relationships).toHaveLength(1)
    const relation = graph.relationships[0]
    expect(relation?.foldedFromEntityId).toBe('entity-enrollment')
    expect(relation?.source).toMatchObject({ entityId: 'entity-student', label: 'N' })
    expect(relation?.target).toMatchObject({ entityId: 'entity-course', label: 'N' })

    const relationAttrs = graph.attributes.filter(
      (attribute) => attribute.ownerElementId === relation?.id,
    )
    expect(relationAttrs.map((attribute) => attribute.name)).toEqual(['score'])
  })

  it('keep-entity 策略保留关联表为普通实体', () => {
    const kept: typeof document = {
      ...document,
      semantic: {
        ...erSemanticOf(document),
        junctionPolicy: 'keep-entity',
      },
    }
    const graphKept = projectChen(kept)
    expect(graphKept.entities.map((entity) => entity.name)).toContain('enrollment')
    expect(graphKept.relationships).toHaveLength(2) // 两条 1:N
  })

  it('junctionDecisions 报告折叠状态', () => {
    const decisions = junctionDecisions(document)
    const enrollment = decisions.find((decision) => decision.entityName === 'enrollment')
    expect(enrollment).toMatchObject({ folded: true, mode: 'auto' })
    expect(foldedJunctionEntityIds(graph)).toContain('entity-enrollment')
  })
})

describe('业务实体不被误折叠', () => {
  it('单 FK + 大量 payload 的表保留为实体', () => {
    const graph = projectChen(
      doc(`
      CREATE TABLE user (id BIGINT PRIMARY KEY, name VARCHAR(40));
      CREATE TABLE order_t (
        id BIGINT PRIMARY KEY,
        user_id BIGINT NOT NULL,
        amount DECIMAL(10,2),
        status VARCHAR(20),
        memo TEXT,
        FOREIGN KEY (user_id) REFERENCES user (id)
      );
    `),
    )
    expect(graph.entities.map((entity) => entity.name)).toContain('order_t')
  })
})

describe('弱实体与标识关系（人工标记）', () => {
  it('setEntityWeakCommand 标记后投影为弱实体', () => {
    const stack = createCommandStack()
    let document = doc(`
      CREATE TABLE employee (id BIGINT PRIMARY KEY, name VARCHAR(40));
      CREATE TABLE dependant (
        id BIGINT PRIMARY KEY,
        employee_id BIGINT NOT NULL,
        name VARCHAR(40),
        FOREIGN KEY (employee_id) REFERENCES employee (id)
      );
    `)
    document = stack.execute(setEntityWeakCommand('entity-dependant', false, true), document)
    const graph = projectChen(document)
    const dependant = graph.entities.find((entity) => entity.name === 'dependant')
    expect(dependant?.weak).toBe(true)
  })
})

describe('关系语义编辑联动', () => {
  it('修改 cardinality/participation/name 后 Chen 端点标签同步', () => {
    const stack = createCommandStack()
    let document = doc(`
      CREATE TABLE person (id BIGINT PRIMARY KEY);
      CREATE TABLE passport (
        person_id BIGINT PRIMARY KEY,
        no VARCHAR(30),
        FOREIGN KEY (person_id) REFERENCES person (id)
      );
    `)
    const relation = erSemanticOf(document).relations[0]
    if (relation === undefined) throw new Error('fixture')

    document = stack.execute(
      setRelationSemanticsCommand(
        relation.id,
        { cardinality: relation.cardinality, inferred: true },
        { cardinality: '1:1', name: '持有', inferred: false },
      ),
      document,
    )
    const graph = projectChen(document)
    const chenRelation = graph.relationships[0]
    expect(chenRelation?.name).toBe('持有')
    // 1:1：source（FK 主键 → total）= 1；target（父端推断 partial）= 0..1
    expect(chenRelation?.source.label).toBe('1')
    expect(chenRelation?.target.label).toBe('0..1')
  })
})

describe('notation 切换与坐标分离', () => {
  it('Chen 坐标写入 chen 视图，不影响 relational', () => {
    const stack = createCommandStack()
    let document = doc(`
      CREATE TABLE a (id BIGINT PRIMARY KEY);
      CREATE TABLE b (a_id BIGINT, FOREIGN KEY (a_id) REFERENCES a (id));
    `)
    document = stack.execute(setNotationCommand('relational', 'chen'), document)
    document = stack.execute(
      moveElementCommand('chen', {
        elementId: 'entity-a',
        from: positionOf(document, 'entity-a'),
        to: { x: 123, y: 456 },
      }),
      document,
    )
    expect(document.views.chen.positions['entity-a']).toEqual({ x: 123, y: 456 })
    expect(document.settings.notation).toBe('chen')
    // relational 坐标未被覆盖
    expect(document.views.relational.positions['entity-a']).not.toEqual({ x: 123, y: 456 })
  })
})

describe('自引用与复合属性边界', () => {
  it('自引用 FK 生成环关系', () => {
    const graph = projectChen(
      doc(`
      CREATE TABLE employee (
        id BIGINT PRIMARY KEY,
        manager_id BIGINT,
        FOREIGN KEY (manager_id) REFERENCES employee (id)
      );
    `),
    )
    expect(graph.relationships).toHaveLength(1)
    expect(graph.relationships[0]?.source.entityId).toBe('entity-employee')
    expect(graph.relationships[0]?.target.entityId).toBe('entity-employee')
  })
})
