import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewDoc, PREVIEW_CSP, RESIZE_MESSAGE } from '../src/preview.mjs';

test('fragment gets viewport, base css and resize script', () => {
  const out = previewDoc('html', '<h1>Hi</h1>');
  assert.match(out, /name="viewport"/);
  assert.match(out, /data-bf-base/);
  assert.match(out, new RegExp(RESIZE_MESSAGE));
  assert.match(out, /<body><h1>Hi<\/h1><\/body>/);
});

test('full document keeps its own body styles', () => {
  const out = previewDoc('html', '<!doctype html><html><head><title>x</title></head><body style="margin:0">a</body></html>');
  assert.doesNotMatch(out, /data-bf-base/);
  assert.match(out, /<head><meta name="viewport"/);
  assert.match(out, /<title>x<\/title><\/head><body style="margin:0">a<\/body>/);
  assert.equal(out.match(/bf-preview-size/g).length, 1);
});

test('document without head gets a head after the html tag', () => {
  assert.match(previewDoc('html', '<html lang="en"><body>hi</body></html>'), /^<html lang="en"><head>[\s\S]*<\/head><body>hi/);
  assert.match(previewDoc('html', '<!DOCTYPE html><body>hi</body>'), /^<!DOCTYPE html><head>[\s\S]*<\/head><body>hi/);
});

test('existing viewport is not duplicated', () => {
  const out = previewDoc('html', '<html><head><meta name="viewport" content="width=device-width"></head><body></body></html>');
  assert.equal(out.match(/name="viewport"/g).length, 1);
});

test('svg is centred without 100vh and dark sets color-scheme', () => {
  const svg = previewDoc('svg', '<svg/>');
  assert.doesNotMatch(svg, /100vh/);
  assert.match(svg, /place-items:center/);
  assert.match(previewDoc('html', '<p>x</p>', { dark: true }), /color-scheme:\s*dark/);
  assert.match(previewDoc('html', '<html><head></head><body></body></html>', { dark: true }), /color-scheme:\s*dark/);
  assert.doesNotMatch(previewDoc('html', '<p>x</p>'), /color-scheme:\s*dark/);
});

test('markdown renders with base styles and the sandbox CSP stays strict', () => {
  const out = previewDoc('markdown', '# Title');
  assert.match(out, /<h[1-3][^>]*>Title<\/h[1-3]>/);
  assert.match(out, /data-bf-base/);
  assert.match(PREVIEW_CSP, /^sandbox allow-scripts;/);
  assert.match(PREVIEW_CSP, /default-src 'none'/);
});
