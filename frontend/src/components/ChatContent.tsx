import { Copy, Download } from 'lucide-react'
import { createContext, useContext, useEffect, useState } from 'react'
import { highlightCode, type Token } from '../chat/highlight'
import ReactMarkdown, { type Components } from 'react-markdown'
import { useDownloads } from './Downloads'

const StreamingCode = createContext(false)

function HighlightedCode({ language, code }: { language: string; code: string }) {
  const streaming = useContext(StreamingCode)
  const [parsed, setParsed] = useState<{ code: string; language: string; tokens: Token[] } | null>(null)
  useEffect(() => {
    if (streaming) return
    let canceled = false
    void highlightCode(language, code).then(tokens => {
      if (!canceled) setParsed({ code, language, tokens })
    }).catch(() => {})
    return () => { canceled = true }
  }, [language, code, streaming])

  if (streaming || parsed?.code !== code || parsed.language !== language || !parsed.tokens.length) return <code>{code}</code>
  const pieces = []
  let end = 0
  for (const { from, to, style } of parsed.tokens) {
    if (from > end) pieces.push(code.slice(end, from))
    pieces.push(<span className={style} key={from}>{code.slice(from, to)}</span>)
    end = to
  }
  return <code>{pieces}{code.slice(end)}</code>
}

const components: Components = {
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
  pre: function CodeBlock({ node, children }) {
    const download = useDownloads()
    const element = node?.children[0]
    if (element?.type !== 'element' || element.tagName !== 'code') return <pre>{children}</pre>
    const className = String(element.properties.className ?? '')
    const language = /language-([\w+#.-]+)/.exec(className)?.[1] ?? ''
    const code = element.children.map(child => child.type === 'text' ? child.value : '').join('')
    return <div className="chat-code">
      <div className="code-tools">
        <span>{language || 'Code'}</span>
        <button type="button" className="cp-action" onClick={() => void download.copy(code)}><Copy size={14} />Copy</button>
        <button type="button" className="cp-action" onClick={() => download.code(language, code)}><Download size={14} />Download</button>
      </div>
      <pre tabIndex={0}><HighlightedCode language={language} code={code} /></pre>
    </div>
  },
}

export function ChatContent({ text, user, streaming = false }: { text: string; user: boolean; streaming?: boolean }) {
  if (user && !/^(?: {0,3}(?:```|~~~)| {4}\S|\t\S)/m.test(text)) return <div className="user-text">{text}</div>
  return <StreamingCode.Provider value={streaming}><div className="markdown"><ReactMarkdown disallowedElements={['img']} components={components}>{text}</ReactMarkdown></div></StreamingCode.Provider>
}
