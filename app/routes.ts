import { type RouteConfig, index, route } from '@react-router/dev/routes';

export default [
  index('routes/home.tsx'),
  route('create', 'routes/create.tsx'),
  route('models', 'routes/models.tsx'),
  route('models/:id', 'routes/model.tsx'),
  route('g/:id', 'routes/generation.tsx'),
  route('u/:username', 'routes/profile.tsx'),
  route('library', 'routes/library.tsx'),
  route('login', 'routes/login.tsx'),
  route('signup', 'routes/signup.tsx'),
  route('logout', 'routes/logout.ts'),
  route('pricing', 'routes/pricing.tsx'),
  route('settings', 'routes/settings.tsx'),
  route('*', 'routes/not-found.tsx'),
] satisfies RouteConfig;
