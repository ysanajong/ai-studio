import { data } from 'react-router';

export function loader() {
  throw data('The page you were looking for does not exist.', { status: 404 });
}

export default function NotFound() {
  return null;
}
