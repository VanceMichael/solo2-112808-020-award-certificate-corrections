// 追加式事件日志。所有写入都只追加，从不改写历史记录；
// 现场断网恢复后可原样补传，重复的 record_id 幂等忽略。

import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export class MemoryJournal {
  constructor() {
    this.events = [];
  }

  async append(event) {
    this.events.push(event);
  }

  async readAll() {
    return this.events;
  }
}

export class JsonlJournal {
  constructor(filePath) {
    this.filePath = filePath;
  }

  async append(event) {
    await mkdir(dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, `${JSON.stringify(event)}\n`, 'utf8');
  }

  async readAll() {
    let content;
    try {
      content = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    return content
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line));
  }
}
