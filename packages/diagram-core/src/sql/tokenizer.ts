/**
 * MySQL DDL 词法分析器（ADR-006）。
 *
 * 产出带行列位置的 token 流，支持：
 * - 反引号标识符（`` 转义）、单/双引号字符串（反斜杠转义）
 * - 行注释（-- 与 #）、块注释
 * - 整数/浮点/负号
 * - 标点： ( ) , ; . = 以及多字符运算符片段（供 DEFAULT 表达式重建）
 */

export type TokenType = 'ident' | 'string' | 'number' | 'punct' | 'eof'

export interface Token {
  type: TokenType
  /** 原始词素（ident 去掉反引号；string 去掉引号并保留转义原文） */
  value: string
  /** ident 的大写形式，用于关键字匹配 */
  upper: string
  line: number
  column: number
}

const PUNCT_CHARS = new Set([
  '(',
  ')',
  ',',
  ';',
  '.',
  '=',
  '<',
  '>',
  '+',
  '-',
  '*',
  '/',
  '!',
  '&',
  '|',
  '~',
  '^',
  ':',
  '?',
])

export class Tokenizer {
  private readonly source: string
  private pos = 0
  private line = 1
  private column = 1
  private readonly tokens: Token[] = []

  constructor(source: string) {
    this.source = source
  }

  tokenize(): Token[] {
    while (this.pos < this.source.length) {
      const char = this.source[this.pos] as string

      if (this.skipWhitespaceAndComments(char)) continue

      if (char === '`') {
        this.tokens.push(this.readQuotedIdent('`'))
        continue
      }
      // 标准 SQL 双引号标识符（PostgreSQL / SQLite / H2 / Oracle）；
      // DDL 语境中 "name" 是标识符而非字符串——兼容跨方言建库脚本的关键
      if (char === '"') {
        this.tokens.push(this.readQuotedIdent('"'))
        continue
      }
      // SQL Server [方括号] 标识符（[ ] 转义 ]]
      if (char === '[') {
        this.tokens.push(this.readQuotedIdent(']'))
        continue
      }
      if (char === "'") {
        this.tokens.push(this.readString(char))
        continue
      }
      if (this.isDigit(char)) {
        this.tokens.push(this.readNumber())
        continue
      }
      if (this.isIdentStart(char)) {
        this.tokens.push(this.readIdent())
        continue
      }
      if (PUNCT_CHARS.has(char)) {
        this.tokens.push(this.makeToken('punct', char))
        this.advance()
        continue
      }

      // 无法识别的字符：跳过（由上层按位置报告问题）
      this.advance()
    }

    this.tokens.push({ type: 'eof', value: '', upper: '', line: this.line, column: this.column })
    return this.tokens
  }

  private skipWhitespaceAndComments(char: string): boolean {
    if (char === ' ' || char === '\t' || char === '\r' || char === '\n') {
      this.advance()
      return true
    }

    // 行注释 -- 与 #
    if (char === '-' && this.source[this.pos + 1] === '-') {
      this.skipUntilLineEnd()
      return true
    }
    if (char === '#') {
      this.skipUntilLineEnd()
      return true
    }

    // 块注释
    if (char === '/' && this.source[this.pos + 1] === '*') {
      this.advance()
      this.advance()
      while (this.pos < this.source.length) {
        const current = this.source[this.pos] as string
        if (current === '*' && this.source[this.pos + 1] === '/') {
          this.advance()
          this.advance()
          return true
        }
        this.advance()
      }
      return true
    }

    return false
  }

  private skipUntilLineEnd(): void {
    while (this.pos < this.source.length && this.source[this.pos] !== '\n') {
      this.advance()
    }
  }

  /** 引号标识符：`` `x` `` / "x" / [x]（闭括号重复 = 转义字符本身） */
  private readQuotedIdent(close: string): Token {
    const startLine = this.line
    const startColumn = this.column
    this.advance() // 开引号
    let value = ''
    while (this.pos < this.source.length) {
      const char = this.source[this.pos] as string
      if (char === close) {
        if (this.source[this.pos + 1] === close) {
          value += close
          this.advance()
          this.advance()
          continue
        }
        this.advance()
        return {
          type: 'ident',
          value,
          upper: value.toUpperCase(),
          line: startLine,
          column: startColumn,
        }
      }
      value += char
      this.advance()
    }
    return {
      type: 'ident',
      value,
      upper: value.toUpperCase(),
      line: startLine,
      column: startColumn,
    }
  }

  private readString(quote: string): Token {
    const startLine = this.line
    const startColumn = this.column
    this.advance() // 开头引号
    let value = ''
    while (this.pos < this.source.length) {
      const char = this.source[this.pos] as string
      if (char === '\\' && this.pos + 1 < this.source.length) {
        value += char
        value += this.source[this.pos + 1] as string
        this.advance()
        this.advance()
        continue
      }
      if (char === quote) {
        if (this.source[this.pos + 1] === quote) {
          value += quote
          this.advance()
          this.advance()
          continue
        }
        this.advance()
        return { type: 'string', value, upper: '', line: startLine, column: startColumn }
      }
      if (char === '\n') break // 未闭合字符串：到行尾为止
      value += char
      this.advance()
    }
    return { type: 'string', value, upper: '', line: startLine, column: startColumn }
  }

  private readNumber(): Token {
    const startLine = this.line
    const startColumn = this.column
    let value = ''
    while (this.pos < this.source.length) {
      const char = this.source[this.pos] as string
      if (this.isDigit(char) || char === '.') {
        value += char
        this.advance()
        continue
      }
      // 科学计数法 1e-5 / 1E+3
      if ((char === 'e' || char === 'E') && value.length > 0) {
        const next = this.source[this.pos + 1]
        if (this.isDigit(next ?? '') || next === '+' || next === '-') {
          value += char
          this.advance()
          if (next === '+' || next === '-') {
            value += next
            this.advance()
          }
          continue
        }
      }
      break
    }
    return { type: 'number', value, upper: '', line: startLine, column: startColumn }
  }

  private readIdent(): Token {
    const startLine = this.line
    const startColumn = this.column
    let value = ''
    while (this.pos < this.source.length) {
      const char = this.source[this.pos] as string
      if (this.isIdentPart(char)) {
        value += char
        this.advance()
        continue
      }
      break
    }
    return {
      type: 'ident',
      value,
      upper: value.toUpperCase(),
      line: startLine,
      column: startColumn,
    }
  }

  private makeToken(type: TokenType, value: string): Token {
    return { type, value, upper: '', line: this.line, column: this.column }
  }

  private isDigit(char: string): boolean {
    return char >= '0' && char <= '9'
  }

  private isIdentStart(char: string): boolean {
    return /[A-Za-z_$\u0080-\uFFFF]/.test(char)
  }

  private isIdentPart(char: string): boolean {
    return /[A-Za-z0-9_$\u0080-\uFFFF]/.test(char)
  }

  private advance(): void {
    if (this.source[this.pos] === '\n') {
      this.line += 1
      this.column = 1
    } else {
      this.column += 1
    }
    this.pos += 1
  }
}

export function tokenize(source: string): Token[] {
  return new Tokenizer(source).tokenize()
}
