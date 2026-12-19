import { courseMaterials } from '../../materials';
import { aboutSection, sectionHref, siteSections } from '../../site-map';

// Keep the existing article index at /campus/ distinct from the interactive /guide/campus.
export const guidePages: {
  section: string;
  sectionId: string;
  courseId?: string;
  title: string;
}[] = [
  ...[...siteSections, aboutSection].map(({ id, title }) => ({
    section: id,
    sectionId: id,
    title,
  })),
  ...Object.entries(courseMaterials).map(([courseId, { title }]) => ({
    section: 'courses/' + courseId,
    sectionId: 'courses',
    courseId,
    title,
  })),
];

export function legacyGuideHref(hash: string) {
  const page = guidePages.find(({ section }) => hash === '#' + section);
  if (page) return sectionHref(page.sectionId, page.courseId);
}
