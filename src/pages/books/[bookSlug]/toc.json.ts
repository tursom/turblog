import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { buildBookTocData, getBookChapters, type Book } from '@/lib/books';

export const prerender = true;

export async function getStaticPaths() {
  const books = await getCollection('books');
  return books.map((book) => ({
    params: { bookSlug: book.data.slug },
    props: { book },
  }));
}

interface Props {
  book: Book;
}

export const GET: APIRoute = async ({ props }) => {
  const { book } = props as Props;
  const chapters = await getBookChapters(book.data.slug);
  return new Response(JSON.stringify(buildBookTocData(book, chapters)), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};
