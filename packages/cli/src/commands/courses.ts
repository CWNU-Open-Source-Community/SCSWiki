import { ROUTES, catalogCoursesResponseSchema } from '@scswiki/shared';
import { type Api, CliError } from '../core/api';
import type { Flags } from './index';

export async function courses(api: Api, _flags: Flags, key: string) {
  const { items } = await api.request(ROUTES.catalogCourses, catalogCoursesResponseSchema);
  if (key) {
    const course = items.find((item) => item.courseKey === key);
    if (!course) throw new CliError('course_not_found', '未找到该课程。', 5);
    return {
      data: course,
      text:
        course.title +
        '\n' +
        course.categories.map((c) => `${c.title}  ${c.resources.join('、')}\n`).join(''),
    };
  }
  const data = {
    items: items.map(({ courseKey, title, categories }) => ({
      courseKey,
      title,
      categories: categories.map((c) => c.title),
    })),
  };
  return {
    data,
    text: data.items
      .map((item) => `${item.courseKey}  ${item.title}  ${item.categories.join('、')}\n`)
      .join(''),
  };
}
