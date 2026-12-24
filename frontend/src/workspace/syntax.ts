import type { Language, LanguageSupport } from '@codemirror/language'

export async function syntaxLanguage(language: string, jsx = false): Promise<Language | LanguageSupport | undefined> {
  switch (language) {
    case 'javascript':
    case 'typescript': return (await import('@codemirror/lang-javascript')).javascript({ typescript: language === 'typescript', jsx })
    case 'python': return (await import('@codemirror/lang-python')).python()
    case 'json': return (await import('@codemirror/lang-json')).json()
    case 'markdown': return (await import('@codemirror/lang-markdown')).markdown()
    case 'html': return (await import('@codemirror/lang-html')).html()
    case 'css': return (await import('@codemirror/lang-css')).css()
    case 'yaml': return (await import('@codemirror/lang-yaml')).yaml()
    case 'shell': {
      const [{ StreamLanguage }, { shell }] = await Promise.all([
        import('@codemirror/language'), import('@codemirror/legacy-modes/mode/shell'),
      ])
      return StreamLanguage.define(shell)
    }
  }
}
