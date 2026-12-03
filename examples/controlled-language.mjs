import { checkControlledLanguage, loadControlledLanguageProfile } from '../js/src/index.js';

const source = 'Кандидат обладает релевантным опытом, который был получен в ходе реализации проектов';
const profile = loadControlledLanguageProfile('ru');
const bytes = Buffer.from(source);

for (const { ruleId, start, end, message, replacement } of checkControlledLanguage(source, profile)) {
  const phrase = bytes.subarray(start, end).toString();
  console.log(`${ruleId} [${start}, ${end}) «${phrase}»`, replacement ?? message);
}
