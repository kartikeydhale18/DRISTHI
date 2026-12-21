import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ShieldCheck, LogOut } from 'lucide-react';

export default function PortalNav({ user, onLogout, rightSlot }) {
  const { pathname } = useLocation();
  const isConsumer = pathname === '/' || pathname.startsWith('/v/');

  const linkCls = (active, color = 'bg-emerald-600 text-white') =>
    `px-3 py-1.5 rounded-lg transition ${
      active ? color : 'text-slate-300 hover:bg-slate-800'
    }`;

  return (
    <header className="bg-slate-900 text-white px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-4 sm:gap-6 flex-wrap">
        <Link to="/" className="flex items-center gap-2 font-bold text-lg">
          <ShieldCheck className="w-6 h-6 text-emerald-400" />
          DRISTHI
        </Link>
        <nav className="flex items-center gap-1 text-xs font-medium flex-wrap">
          <Link to="/" className={linkCls(isConsumer)}>
            Consumer Verify
          </Link>
          <Link to="/manufacturer" className={linkCls(pathname === '/manufacturer')}>
            Manufacturer
          </Link>
          <Link
            to="/lab"
            className={linkCls(pathname === '/lab', 'bg-sky-600 text-white')}
          >
            NABL Lab
          </Link>
          <Link
            to="/admin"
            className={linkCls(pathname === '/admin', 'bg-indigo-600 text-white')}
          >
            Admin
          </Link>
        </nav>
      </div>

      <div className="flex items-center gap-2">
        {rightSlot}
        {user && (
          <div className="flex items-center gap-2 text-xs">
            <span className="bg-slate-800 border border-slate-700 px-2.5 py-1 rounded-lg text-slate-200">
              {user.username} ({user.role})
            </span>
            {onLogout && (
              <button
                onClick={onLogout}
                className="bg-slate-800 hover:bg-slate-700 p-1.5 rounded-lg border border-slate-700 text-slate-300"
                title="Sign out"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
