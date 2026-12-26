import { expect, it } from 'vitest';
import {
  MATERIAL_CDN_ORIGIN,
  MATERIAL_CDN_PREFIX,
  isMaterialCdnHref,
  materialCdnBase,
} from '../src/material-cdn';

it('builds the course folder from the constants', () => {
  expect(new URL(MATERIAL_CDN_ORIGIN).origin).toBe(MATERIAL_CDN_ORIGIN);
  expect(MATERIAL_CDN_PREFIX).toBe('/public/materials/');
  expect(materialCdnBase('computer-os')).toBe(
    'https://files.scswiki.com/public/materials/computer-os/',
  );
  expect(isMaterialCdnHref(`${materialCdnBase('c')}notes.pdf`)).toBe(true);
});

it.each([
  '/materials/c/notes.pdf',
  'http://files.scswiki.com/public/materials/c/notes.pdf',
  'https://files.scswiki.com/quarantine/c/notes.pdf',
  'https://files.scswiki.com.evil.example/public/materials/c/notes.pdf',
  'https://files.scswiki.com@evil.example/public/materials/c/notes.pdf',
  '',
])('does not take %s for a CDN file', (href) => expect(isMaterialCdnHref(href)).toBe(false));
