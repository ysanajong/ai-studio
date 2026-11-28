import { useEffect, useState } from 'react';
import { Form, Link, NavLink, useLocation } from 'react-router';
import { useMe } from '~/lib/auth';
import Avatar from './Avatar';

export default function Nav() {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname]);

  return (
    <header className="nav">
      <div className="nav-inner">
        <Link to="/" className="brand">
          <span className="brand-mark">A</span>
          <span className="brand-name">Atelier</span>
        </Link>
        <nav className="nav-links">
          <NavLink to="/" end>Explore</NavLink>
          <NavLink to="/create">Create</NavLink>
          <NavLink to="/models">Models</NavLink>
          <NavLink to="/pricing">Pricing</NavLink>
        </nav>
        <div className="nav-right">
          {me ? (
            <>
              <Link to="/pricing" className="credits" title="Credits">
                <span className="credits-dot" /> {me.credits.toLocaleString('en-US')}
              </Link>
              <div className="menu-wrap">
                <button className="avatar-btn" onClick={() => setOpen((o) => !o)} aria-label="Account menu" aria-expanded={open}>
                  <Avatar name={me.username} url={me.avatarUrl} size={34} />
                </button>
                {open && (
                  <div className="menu" onMouseLeave={() => setOpen(false)}>
                    <div className="menu-head">@{me.username}</div>
                    <Link to={`/u/${me.username}`}>Profile</Link>
                    <Link to="/library">My library</Link>
                    <Link to="/settings">Settings</Link>
                    <Form method="post" action="/logout">
                      <button type="submit">Log out</button>
                    </Form>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <Link to="/login" className="btn ghost sm">Log in</Link>
              <Link to="/signup" className="btn sm">Sign up</Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
