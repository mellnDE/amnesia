import { Fragment, type ReactNode } from 'react';

/**
 * Fills the {name} placeholders of an already translated text with React nodes (links, bold, code …),
 * so a sentence stays one translation key: `fillNodes(t('Erstelle einen {code}.'), { code: <strong>…</strong> })`.
 * Unknown placeholders stay as they are.
 */
export function fillNodes(text: string, parts: Record<string, ReactNode>): ReactNode[] {
  return text
    .split(/(\{\w+\})/)
    .filter((piece) => piece !== '')
    .map((piece, i) => {
      const name = /^\{(\w+)\}$/.exec(piece)?.[1];
      return <Fragment key={i}>{name !== undefined && name in parts ? parts[name] : piece}</Fragment>;
    });
}
