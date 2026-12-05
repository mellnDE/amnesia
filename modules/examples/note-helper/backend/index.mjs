// Isolated backend handler for the "note-helper" example module (2.37).
export async function handle(method, payload) {
  const today = new Date().toISOString().slice(0, 10);
  if (method === 'prompt') {
    const en = payload && typeof payload === 'object' && payload.lang === 'en';
    const body = en
      ? `# Daily Prompt (${today})\n\n- What matters most today?\n- What can wait?\n`
      : `# Tagesimpuls (${today})\n\n- Was ist heute am wichtigsten?\n- Was kann warten?\n`;
    return {
      title: today,
      body,
      message: en ? `Daily prompt ready (${today})` : `Tagesimpuls bereit (${today})`,
    };
  }
  if (method === 'format') {
    const rawTitle = payload && typeof payload === 'object' && typeof payload.title === 'string' ? payload.title.trim() : 'Notiz';
    const title = rawTitle || 'Notiz';
    return {
      title,
      body: `# ${title}\n\nErstellt am ${today}\n`,
    };
  }
  throw Object.assign(new Error(`Unbekannte Backend-Methode: ${method}`), { code: 'unknown_method', status: 400 });
}
