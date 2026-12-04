import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mobileQuestion } from '../src/render.mjs';

const questions = ['choice', 'required', 'note', 'upload', 'preview'].map((id) => ({ id }));

test('mobile question keeps its anchor or picks the next then previous visible question', () => {
  const visible = [questions[0], ...questions.slice(2)];
  assert.equal(mobileQuestion(questions, visible, 'upload', questions[0]), questions[3]);
  assert.equal(mobileQuestion(questions, visible, 'required', questions[0]), questions[2]);
  assert.equal(mobileQuestion(questions, visible.slice(0, -1), 'preview'), questions[3]);
  assert.equal(mobileQuestion(questions, visible, null, questions[3]), questions[3]);
  assert.equal(mobileQuestion(questions, [], 'choice'), undefined);
});
