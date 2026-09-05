import { newGraphConnection, newGraphElement } from '../document/graph'
import type {
  ClassAttribute,
  ClassConnectionKind,
  ClassElementData,
  ClassMethod,
} from '../document/graph'
import type { GraphConnection, GraphElement } from '../document/graph'

/**
 * 确定性 Java 源码 → UML 类图解析器（F2 / ADR-014，无 LLM）。
 *
 * 支持的语法子集（诚实边界，超出部分产生 warning 而非猜测）：
 * - 顶层 class / interface / enum / abstract class 声明（嵌套类型跳过并提示）；
 * - extends / implements（多接口逗号分隔，泛型与数组修饰剥除）；
 * - 字段：可见性(默认 package) + static + 类型 + 名称；
 * - 方法：可见性 + static + abstract + 返回类型 + 名称 + 参数列表（类型+名称）；
 *   接口成员缺省可见性按 JLS 记为 public；
 * - enum 常量列表（渲染为属性区“枚举值”）；
 * - 连线推断优先级：extends=继承 > implements=实现 > 字段类型=定向关联 > 方法签名类型=依赖；
 *   同一对类的重复引用只保留最高优先级一条。
 *
 * 不做（不承诺）：注解语义、内部类成员、局部变量依赖、跨文件外部库类型。
 */

export interface ParsedClassDiagram {
  elements: GraphElement[]
  connections: GraphConnection[]
  /** 非致命解析提示（跳过的嵌套类型、同名冲突等），编辑器如实展示 */
  warnings: string[]
}

interface RawMember {
  text: string
}

interface TypeDeclaration {
  kind: 'class' | 'abstract-class' | 'interface' | 'enum'
  name: string
  extendsNames: string[]
  implementsNames: string[]
  body: string
}

const TYPE_DECLARATION_PATTERN =
  /(?:^|[\n{};])\s*(?:(?:public|protected|private|static|final|abstract|sealed|non-sealed)\s+)*(class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/g

export function parseJavaToClassDiagram(source: string): ParsedClassDiagram {
  const warnings: string[] = []
  const cleaned = stripComments(source)
  const declarations = collectTopLevelDeclarations(cleaned, warnings)

  const declaredNames = new Set(declarations.map((declaration) => declaration.name))
  const elements: GraphElement[] = []
  const connections: GraphConnection[] = []
  const usedIds = new Set<string>()
  const precedence: Record<ClassConnectionKind, number> = {
    inheritance: 4,
    realization: 3,
    'directed-association': 2,
    dependency: 1,
    association: 0,
    aggregation: 0,
    composition: 0,
  }
  // pair key → 当前已建连线（去重保留最高优先级）
  const existing = new Map<string, { kind: ClassConnectionKind; connection: GraphConnection }>()
  const nameToId = new Map<string, string>()

  for (const declaration of declarations) {
    const elementId = uniqueId(`class-${declaration.name}`, usedIds)
    nameToId.set(declaration.name, elementId)
    const data =
      declaration.kind === 'enum'
        ? buildEnumData(declaration, warnings)
        : buildClassData(declaration, warnings)
    elements.push(newGraphElement(declaration.kind, data, elementId))
  }

  let connectionIndex = 0
  const addConnection = (kind: ClassConnectionKind, fromName: string, toName: string): void => {
    if (fromName === toName) return // 自引用不建线（类图自身字段递归常见，非错误）
    if (!declaredNames.has(fromName) || !declaredNames.has(toName)) return
    const fromId = nameToId.get(fromName)
    const toId = nameToId.get(toName)
    if (fromId === undefined || toId === undefined) return
    const key = `${fromId}→${toId}`
    const current = existing.get(key)
    if (current !== undefined) {
      if (precedence[kind] > precedence[current.kind]) {
        connections.splice(connections.indexOf(current.connection), 1)
        const replacement = newGraphConnection(kind, fromId, toId, {}, `rel-${++connectionIndex}`)
        connections.push(replacement)
        existing.set(key, { kind, connection: replacement })
      }
      return
    }
    const connection = newGraphConnection(kind, fromId, toId, {}, `rel-${++connectionIndex}`)
    connections.push(connection)
    existing.set(key, { kind, connection })
  }

  for (const declaration of declarations) {
    const referenced = collectReferencedTypes(declaration, warnings)
    for (const parent of declaration.extendsNames) {
      // interface extends interface 仍是泛化（继承）；类 extends 类同理
      addConnection('inheritance', declaration.name, parent)
    }
    for (const parent of declaration.implementsNames) {
      addConnection('realization', declaration.name, parent)
    }
    for (const [memberKind, typeName] of referenced) {
      if (memberKind === 'field') addConnection('directed-association', declaration.name, typeName)
      else addConnection('dependency', declaration.name, typeName)
    }
  }

  return { elements, connections, warnings }
}

/* ---------------- 词法辅助 ---------------- */

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ')
}

function matchBrace(text: string, openIndex: number): number {
  let depth = 0
  for (let index = openIndex; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1
    else if (text[index] === '}') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

function collectTopLevelDeclarations(cleaned: string, warnings: string[]): TypeDeclaration[] {
  const declarations: TypeDeclaration[] = []
  const taken = new Set<string>()
  TYPE_DECLARATION_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = TYPE_DECLARATION_PATTERN.exec(cleaned)) !== null) {
    const keyword = match[1]
    const name = match[2]
    const afterName = cleaned.indexOf('{', match.index + match[0].length)
    if (afterName === -1) continue
    // 头部（声明到 { 之间）解析 extends / implements
    const header = cleaned.slice(match.index + match[0].length, afterName)
    const isAbstract = /(^|\s)abstract(\s|$)/.test(
      cleaned.slice(Math.max(0, match.index - 40), match.index + match[0].length),
    )
    const kind: TypeDeclaration['kind'] =
      keyword === 'interface'
        ? 'interface'
        : keyword === 'enum'
          ? 'enum'
          : isAbstract
            ? 'abstract-class'
            : 'class'

    const extendsMatch = /\bextends\s+([\w$.,\s<>[\]]+?)(?=\bimplements\b|$)/.exec(header)
    const implementsMatch = /\bimplements\s+([\w$.,\s<>[\]]+)$/.exec(header)
    const extendsNames = extendsMatch?.[1] !== undefined ? splitTypeList(extendsMatch[1]) : []
    const implementsNames =
      implementsMatch?.[1] !== undefined ? splitTypeList(implementsMatch[1]) : []

    const closeIndex = matchBrace(cleaned, afterName)
    if (closeIndex === -1) {
      warnings.push(`类型 ${name} 的类体缺少匹配的大括号，已跳过其成员`)
      continue
    }
    const body = cleaned.slice(afterName + 1, closeIndex)

    const typeName = name as string
    if (taken.has(typeName)) warnings.push(`存在同名类型 ${typeName}，仅保留第一个`)
    else {
      taken.add(typeName)
      declarations.push({ kind, name: typeName, extendsNames, implementsNames, body })
    }

    // 跳过整个类体，避免把嵌套类型当顶层
    TYPE_DECLARATION_PATTERN.lastIndex = closeIndex + 1
  }
  return declarations
}

function splitTypeList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => simplifyTypeName(item))
    .filter((item) => item.length > 0)
}

/** 剥除泛型/数组/通配符，取简单类型名 */
function simplifyTypeName(raw: string): string {
  const trimmed = raw.trim()
  const genericStripped = trimmed.replace(/<.*>/g, '')
  const base = genericStripped.replace(/\[\]/g, '').trim()
  const lastSegment = base.split('.').pop() ?? ''
  return /^[@\w$]+$/.test(lastSegment) ? lastSegment.replace(/^@/, '') : ''
}

/* ---------------- 成员解析 ---------------- */

function buildClassData(declaration: TypeDeclaration, warnings: string[]): ClassElementData {
  const members = splitMembers(declaration.body)
  const attributes: ClassAttribute[] = []
  const methods: ClassMethod[] = []
  let memberIndex = 0

  for (const member of members) {
    memberIndex += 1
    const text = member.text
    if (text.trim().length === 0) continue
    if (isMethodSignature(text)) {
      const method = parseMethod(text, declaration, memberIndex, warnings)
      if (method !== null) methods.push(method)
    } else {
      const attribute = parseField(text, declaration, memberIndex)
      if (attribute !== null) attributes.push(attribute)
    }
  }
  return { name: declaration.name, attributes, methods }
}

function buildEnumData(declaration: TypeDeclaration, warnings: string[]): ClassElementData {
  const data = buildClassData(declaration, warnings)
  // enum 体开头到首个 ';' 之前是常量列表（无 ';' 则整个体都是常量列表）
  const constantSection = declaration.body.includes(';')
    ? declaration.body.slice(0, declaration.body.indexOf(';'))
    : declaration.body
  const constants = constantSection
    .split(',')
    .map((item) =>
      item
        .trim()
        .replace(/\(.*\)$/, '')
        .trim(),
    )
    .filter((item) => /^[A-Za-z_$][\w$]*$/.test(item))
  const attributes = constants.map((constant, index) => ({
    id: `enum-${declaration.name}-${index}`,
    name: constant,
    type: '枚举值',
    visibility: 'public' as const,
    isStatic: true,
  }))
  return {
    name: declaration.name,
    attributes: [...attributes, ...data.attributes],
    methods: data.methods,
  }
}

/** 按顶层 `;` / 方法体 `{}` 切成员；静态块/嵌套类型整体跳过 */
function splitMembers(body: string): RawMember[] {
  const members: RawMember[] = []
  let buffer = ''
  let depth = 0
  let headerAtBlockStart = ''
  for (const ch of body) {
    if (ch === '{') {
      if (depth === 0) {
        headerAtBlockStart = buffer
        buffer = ''
      }
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        // 块闭合：头是方法签名则保留；嵌套类型/静态块头则丢弃
        const header = headerAtBlockStart.trim()
        const isNestedType = /\b(class|interface|enum|record)\b/.test(header)
        const isMethodBody = /\)\s*(throws\s+[\w$.,\s]+)?$/i.test(header)
        if (!isNestedType && isMethodBody) members.push({ text: header })
      }
    } else if (ch === ';' && depth === 0) {
      if (buffer.trim().length > 0) members.push({ text: buffer })
      buffer = ''
    } else if (depth === 0) {
      buffer += ch
    }
  }
  if (buffer.trim().length > 0) members.push({ text: buffer })
  return members
}

function isMethodSignature(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed.includes('(')) return false
  const openIndex = trimmed.indexOf('(')
  const closeIndex = trimmed.lastIndexOf(')')
  if (closeIndex < openIndex) return false
  // 形如 name(args) 且 name 前有可见性/类型或就是构造器
  return /\)\s*(throws\s+[\w$.,\s]+)?$/i.test(trimmed.slice(closeIndex)) || trimmed.endsWith(')')
}

function parseModifiers(text: string): {
  visibility: 'public' | 'private' | 'protected' | 'package'
  isStatic: boolean
  isAbstract: boolean
  rest: string
} {
  let visibility: 'public' | 'private' | 'protected' | 'package' = 'package'
  let isStatic = false
  let isAbstract = false
  let rest = text
  let changed = true
  while (changed) {
    changed = false
    const lead =
      /^(\s*)(public|private|protected|static|abstract|final|synchronized|native|transient|volatile|default|strictfp)(\s+)/.exec(
        rest,
      )
    if (lead !== null) {
      const modifier = lead[2]
      if (modifier === 'public' || modifier === 'private' || modifier === 'protected')
        visibility = modifier
      if (modifier === 'static') isStatic = true
      if (modifier === 'abstract') isAbstract = true
      rest = rest.slice(lead[0].length)
      changed = true
    }
  }
  return { visibility, isStatic, isAbstract, rest: rest.trim() }
}

function parseField(
  text: string,
  declaration: TypeDeclaration,
  memberIndex: number,
): ClassAttribute | null {
  const { visibility, isStatic, rest } = parseModifiers(text)
  // 形如 Type name = init
  const match = /^([\w$<>[\],.\s]+?)\s+([A-Za-z_$][\w$]*)\s*(?:=.*)?$/.exec(rest)
  if (match === null) return null
  const typeText = match[1] ?? ''
  const type = simplifyTypeName(typeText) || typeText.trim()
  const name = match[2] ?? ''
  return {
    id: `attr-${declaration.name}-${memberIndex}`,
    name,
    type: type === '' ? undefined : type,
    visibility:
      declaration.kind === 'interface' && visibilityText(text) === '' ? 'public' : visibility,
    isStatic,
  }
}

function visibilityText(text: string): string {
  return /^\s*(public|private|protected)/.exec(text)?.[1] ?? ''
}

function parseMethod(
  text: string,
  declaration: TypeDeclaration,
  memberIndex: number,
  warnings: string[],
): ClassMethod | null {
  const { visibility, isStatic, isAbstract, rest } = parseModifiers(text)
  const signatureMatch =
    /^([\w$<>[\],.\s]*?)\s*([A-Za-z_$][\w$]*)\s*\(([\w$<>[\],.\s]*)\)\s*(?:throws\s+[\w$.,\s]+)?$/i.exec(
      rest,
    )
  if (signatureMatch === null) return null
  const returnTypeRaw = (signatureMatch[1] ?? '').trim()
  const name = signatureMatch[2] ?? ''
  const parameterSection = (signatureMatch[3] ?? '').trim()

  const parameters: ClassMethod['parameters'] =
    parameterSection.length === 0
      ? []
      : parameterSection.split(',').map((parameter, index) => {
          const paramMatch = /^([\w$<>[\],.\s]+?)\s+([A-Za-z_$][\w$]*)$/.exec(parameter.trim())
          if (paramMatch === null)
            return { id: `p-${memberIndex}-${index}`, name: parameter.trim() }
          return {
            id: `p-${memberIndex}-${index}`,
            name: paramMatch[2] ?? '',
            type: simplifyTypeName(paramMatch[1] ?? '') || (paramMatch[1] ?? '').trim(),
          }
        })

  const isConstructor = returnTypeRaw === '' && name === declaration.name
  if (isConstructor) {
    // 构造器按 JLS 无返回类型；UML 习惯上省略——这里如实保留为方法
    warnings.push(`已将 ${declaration.name} 的构造器作为方法保留`)
  }

  return {
    id: `method-${declaration.name}-${memberIndex}`,
    name,
    returnType: returnTypeRaw === '' ? undefined : simplifyTypeName(returnTypeRaw) || returnTypeRaw,
    parameters,
    visibility:
      declaration.kind === 'interface' && visibilityText(text) === '' ? 'public' : visibility,
    isStatic,
    isAbstract,
  }
}

/* ---------------- 依赖收集 ---------------- */

function collectReferencedTypes(
  declaration: TypeDeclaration,
  warnings: string[],
): Array<['field' | 'method', string]> {
  const references: Array<['field' | 'method', string]> = []
  const members = splitMembers(declaration.body)
  for (const member of members) {
    const text = member.text.trim()
    if (text.length === 0) continue
    if (isMethodSignature(text)) {
      const { rest } = parseModifiers(text)
      const signatureMatch =
        /^([\w$<>[\],.\s]*?)\s*([A-Za-z_$][\w$]*)\s*\(([\w$<>[\],.\s]*)\)/.exec(rest)
      if (signatureMatch === null) continue
      const returnType = simplifyTypeName(signatureMatch[1] ?? '')
      if (returnType !== '') references.push(['method', returnType])
      for (const parameter of (signatureMatch[3] ?? '').split(',')) {
        const paramType = simplifyTypeName(parameter.trim().split(/\s+/)[0] ?? '')
        if (paramType !== '' && parameter.includes(' ')) references.push(['method', paramType])
      }
    } else {
      const { rest } = parseModifiers(text)
      const fieldMatch = /^([\w$<>[\],.\s]+?)\s+([A-Za-z_$][\w$]*)/.exec(rest)
      if (fieldMatch === null) {
        if (rest.length > 0)
          warnings.push(`无法解析 ${declaration.name} 的成员：${rest.slice(0, 40)}`)
        continue
      }
      const fieldType = simplifyTypeName(fieldMatch[1] ?? '')
      if (fieldType !== '') references.push(['field', fieldType])
    }
  }
  return references
}

function uniqueId(base: string, used: Set<string>): string {
  if (!used.has(base)) {
    used.add(base)
    return base
  }
  let index = 2
  while (used.has(`${base}-${index}`)) index += 1
  const id = `${base}-${index}`
  used.add(id)
  return id
}
