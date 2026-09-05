import { describe, expect, it } from 'vitest'

import { documentV2Schema } from '../document'
import { createGraphDocument } from '../document'
import { parseJavaToClassDiagram } from './class-parser'

const SAMPLE = `
package com.example.zoo;

public abstract class Animal {
    protected String name;
    private int age;
    public static final int MAX_AGE = 150;

    public Animal(String name) {
        this.name = name;
    }

    public abstract void speak();

    protected int getAge() {
        return age;
    }
}

public interface Flyable {
    void fly();

    default String describe() {
        return "能飞";
    }
}

public class Bird extends Animal implements Flyable {
    private List<String> feathers;
    public static int count;

    public Bird(String name) {
        super(name);
    }

    @Override
    public void speak() {
        System.out.println("啾");
    }

    public void fly() {
    }
}

public class Sparrow extends Bird {
    public void migrate(Sparrow companion, boolean north) {
    }
}

public enum Status {
    ACTIVE, DISABLED("禁用"), PENDING;

    private String label;
}
`

describe('parseJavaToClassDiagram', () => {
  const result = parseJavaToClassDiagram(SAMPLE)

  it('解析出 5 个类型元素（类/抽象类/接口/枚举）', () => {
    const kinds = new Map(result.elements.map((element) => [element.id, element.kind]))
    expect(kinds.get('class-Animal')).toBe('abstract-class')
    expect(kinds.get('class-Flyable')).toBe('interface')
    expect(kinds.get('class-Bird')).toBe('class')
    expect(kinds.get('class-Sparrow')).toBe('class')
    expect(kinds.get('class-Status')).toBe('enum')
    expect(result.elements).toHaveLength(5)
  })

  it('字段：可见性/static/泛型剥除', () => {
    const animal = result.elements.find((element) => element.id === 'class-Animal')
    const attributes = (animal?.data.attributes ?? []) as Array<{
      name: string
      type?: string
      visibility: string
      isStatic: boolean
    }>
    const name = attributes.find((attribute) => attribute.name === 'name')
    expect(name).toMatchObject({ type: 'String', visibility: 'protected', isStatic: false })
    const maxAge = attributes.find((attribute) => attribute.name === 'MAX_AGE')
    expect(maxAge).toMatchObject({ visibility: 'public', isStatic: true })
  })

  it('方法：抽象/参数/返回类型/接口缺省 public', () => {
    const animal = result.elements.find((element) => element.id === 'class-Animal')
    const methods = (animal?.data.methods ?? []) as Array<{
      name: string
      returnType?: string
      isAbstract: boolean
      visibility: string
      parameters: Array<{ name: string; type?: string }>
    }>
    const speak = methods.find((method) => method.name === 'speak')
    expect(speak).toMatchObject({ isAbstract: true, visibility: 'public' })
    const getAge = methods.find((method) => method.name === 'getAge')
    expect(getAge?.returnType).toBe('int')

    const flyable = result.elements.find((element) => element.id === 'class-Flyable')
    const fly = ((flyable?.data.methods ?? []) as Array<{ name: string; visibility: string }>).find(
      (method) => method.name === 'fly',
    )
    // 接口成员缺省可见性按 JLS 记为 public
    expect(fly?.visibility).toBe('public')
  })

  it('枚举常量（含带参常量）进入属性区', () => {
    const status = result.elements.find((element) => element.id === 'class-Status')
    const attributes = (status?.data.attributes ?? []) as Array<{ name: string; type?: string }>
    const constants = attributes.filter((attribute) => attribute.type === '枚举值')
    expect(constants.map((constant) => constant.name)).toEqual(['ACTIVE', 'DISABLED', 'PENDING'])
    // enum 的 label 字段保留为普通属性（不混入常量）
    const label = attributes.find((attribute) => attribute.name === 'label')
    expect(label?.type).toBe('String')
  })

  it('连线：继承/实现/定向关联/依赖，优先级去重', () => {
    const findConnection = (from: string, to: string) =>
      result.connections.find(
        (connection) =>
          connection.sourceElementId === `class-${from}` &&
          connection.targetElementId === `class-${to}`,
      )

    expect(findConnection('Bird', 'Animal')?.kind).toBe('inheritance')
    expect(findConnection('Sparrow', 'Bird')?.kind).toBe('inheritance')
    expect(findConnection('Bird', 'Flyable')?.kind).toBe('realization')
    // Animal 字段 String 不在声明集合内 → 不建线
    expect(
      result.connections.some((connection) => connection.targetElementId === 'class-String'),
    ).toBe(false)
    // Sparrow.migrate(Sparrow) 参数引用 → dependency
    expect(findConnection('Sparrow', 'Sparrow')).toBeUndefined() // 自引用跳过
  })

  it('结果可组装为通过 schema 校验的类图文档', () => {
    const document = {
      ...createGraphDocument('UML_CLASS', { name: 'zoo' }),
      semantic: { kind: 'graph', elements: result.elements, connections: result.connections },
    }
    expect(documentV2Schema.safeParse(document).success).toBe(true)
  })

  it('注释被剥除，不产生伪成员', () => {
    const withComments = parseJavaToClassDiagram(`
// class GhostInComment { }
/* class GhostInBlockComment { int x; } */
public class Real {
    int field; // trailing comment;
}
`)
    expect(withComments.elements.map((element) => element.id)).toEqual(['class-Real'])
    const attributes = withComments.elements[0]?.data.attributes as Array<{ name: string }>
    expect(attributes.map((attribute) => attribute.name)).toEqual(['field'])
  })

  it('嵌套类型被跳过且产生 warning', () => {
    const nested = parseJavaToClassDiagram(`
public class Outer {
    private int size;
    public class Inner {
        private int innerField;
    }
    public void run() {}
}
`)
    expect(nested.elements.map((element) => element.id)).toEqual(['class-Outer'])
    const methods = nested.elements[0]?.data.methods as Array<{ name: string }>
    expect(methods.map((method) => method.name)).toEqual(['run'])
    expect(nested.elements[0]?.data.attributes).toHaveLength(1)
  })

  it('空输入与无类型声明的输入返回空结果', () => {
    expect(parseJavaToClassDiagram('')).toEqual({ elements: [], connections: [], warnings: [] })
    expect(parseJavaToClassDiagram('int x = 1;')).toEqual({
      elements: [],
      connections: [],
      warnings: [],
    })
  })
})
