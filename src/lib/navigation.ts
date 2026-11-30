import type { NavIconName } from '@/components/NavIcon.astro';

export const navigationLinks: ReadonlyArray<{
  href: string;
  label: string;
  icon: NavIconName;
}> = [
  { href: '/', label: '最新文章', icon: 'home' },
  { href: '/books/', label: '图书', icon: 'books' },
  { href: '/scripts/', label: '脚本', icon: 'scripts' },
  { href: '/archive/', label: '归档', icon: 'archive' },
  { href: '/tags/', label: '标签索引', icon: 'tags' },
  { href: '/about/', label: '关于作者', icon: 'about' },
];
