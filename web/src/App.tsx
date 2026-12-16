import { FormEvent, useEffect, useState } from 'react';

type Staff = { id: string; name: string; email: string; role: 'VIEWER' };
type Product = {
  id: string;
  brand: string;
  category: string;
  name: string;
  ram: number | null;
  storage: number | null;
  colour: string | null;
  tracking: 'SERIAL' | 'QUANTITY';
  totalOnHand: number;
};
type StockLocation = { id: string; code: string; name: string; qty: number };
type StockResult = {
  product: Pick<Product, 'id' | 'brand' | 'category' | 'name' | 'tracking'>;
  sites: StockLocation[];
};

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof body.error === 'string' ? body.error : 'Something went wrong. Please try again.';
    throw new Error(message);
  }
  return body as T;
}

function App() {
  const [staff, setStaff] = useState<Staff | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [search, setSearch] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productsError, setProductsError] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [stock, setStock] = useState<StockResult | null>(null);
  const [stockLoading, setStockLoading] = useState(false);
  const [stockError, setStockError] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/v1/auth/me', { credentials: 'same-origin' })
      .then((response) => response.ok ? response.json() : null)
      .then((body: { staff?: Staff } | null) => { if (active) setStaff(body?.staff ?? null); })
      .catch(() => { if (active) setStaff(null); })
      .finally(() => { if (active) setCheckingSession(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!staff) return;
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    setProductsLoading(true);
    setProductsError('');
    fetch('/api/v1/products?' + params.toString(), { credentials: 'same-origin', signal: controller.signal })
      .then(readJson<{ products: Product[] }>)
      .then((body) => {
        setProducts(body.products);
        setSelectedId((current) => body.products.some((product) => product.id === current)
          ? current
          : body.products[0]?.id ?? '');
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setProductsError(error instanceof Error ? error.message : 'Could not load products.');
        setProducts([]);
      })
      .finally(() => { if (!controller.signal.aborted) setProductsLoading(false); });
    return () => controller.abort();
  }, [staff, search]);

  useEffect(() => {
    if (!staff || !selectedId) {
      setStock(null);
      setStockError('');
      return;
    }
    const controller = new AbortController();
    setStockLoading(true);
    setStockError('');
    fetch('/api/v1/stock?productId=' + encodeURIComponent(selectedId), {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(readJson<StockResult>)
      .then(setStock)
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setStockError(error instanceof Error ? error.message : 'Could not load stock levels.');
        setStock(null);
      })
      .finally(() => { if (!controller.signal.aborted) setStockLoading(false); });
    return () => controller.abort();
  }, [staff, selectedId]);

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoginError('');
    setLoggingIn(true);
    try {
      const response = await fetch('/api/v1/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const body = await readJson<{ staff: Staff }>(response);
      setStaff(body.staff);
      setPassword('');
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : 'Could not sign in.');
    } finally {
      setLoggingIn(false);
    }
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } finally {
      setStaff(null);
      setProducts([]);
      setSelectedId('');
      setStock(null);
      setLoggingOut(false);
    }
  }

  if (checkingSession) {
    return <main className="loading-page"><span className="loader" aria-hidden="true" />Checking your session…</main>;
  }

  if (!staff) {
    return (
      <main className="login-page">
        <div className="login-shell">
          <a className="wordmark" href="/" aria-label="StockRoom home"><span className="wordmark-icon">S</span>StockRoom</a>
          <section className="login-card" aria-labelledby="login-title">
            <div className="eyebrow"><span className="status-dot" /> ZENMARK DIGITAL · STAGING</div>
            <h1 id="login-title">Welcome back</h1>
            <p className="login-subtitle">Sign in to view stock across your locations.</p>
            <form onSubmit={handleLogin} className="login-form">
              <label htmlFor="email">Work email</label>
              <input
                id="email"
                type="email"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="you@company.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
              <label htmlFor="password">Password</label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                placeholder="Enter your password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
              {loginError && <p className="form-error" role="alert">{loginError}</p>}
              <button className="primary-button login-button" type="submit" disabled={loggingIn}>
                {loggingIn ? 'Signing in…' : 'Sign in'} <span aria-hidden="true">→</span>
              </button>
            </form>
            <p className="login-footnote">Accounts are provisioned by your project team.</p>
          </section>
          <p className="page-footnote">StockRoom · Inventory visibility for every location</p>
        </div>
      </main>
    );
  }

  const selectedProduct = products.find((product) => product.id === selectedId);
  const locationCount = stock?.sites.length ?? 0;

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="wordmark" href="/" aria-label="StockRoom home"><span className="wordmark-icon">S</span>StockRoom</a>
        <div className="topbar-right">
          <span className="environment-pill"><span className="status-dot" /> STAGING</span>
          <span className="user-name">{staff.name}</span>
          <button className="quiet-button" type="button" onClick={handleLogout} disabled={loggingOut}>
            {loggingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </header>
      <main className="inventory-main">
        <div className="page-heading">
          <div>
            <div className="eyebrow">ZENMARK DIGITAL</div>
            <h1>Stock overview</h1>
            <p>Search the catalog and see current quantities at each location.</p>
          </div>
          <div className="summary-chip"><span className="summary-icon">▦</span><span><strong>{products.length}</strong><small>products shown</small></span></div>
        </div>

        <section className="inventory-grid" aria-label="Inventory overview">
          <div className="catalog-panel panel">
            <div className="panel-header">
              <div><h2>Product catalog</h2><p>Search by product, brand, or category</p></div>
              <span className="panel-count">{productsLoading ? '…' : products.length}</span>
            </div>
            <label className="search-field">
              <span className="search-icon" aria-hidden="true">⌕</span>
              <span className="visually-hidden">Search products</span>
              <input
                type="search"
                placeholder="Try “Demo Phone”"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              {search && <button type="button" className="clear-search" onClick={() => setSearch('')} aria-label="Clear search">×</button>}
            </label>
            {productsError && <p className="inline-error" role="alert">{productsError}</p>}
            <div className="product-list" aria-live="polite">
              {productsLoading && products.length === 0 && <div className="list-message">Loading products…</div>}
              {!productsLoading && !productsError && products.length === 0 && <div className="list-message">No products found. Try a different search.</div>}
              {products.map((product) => (
                <button
                  type="button"
                  className={'product-row' + (selectedId === product.id ? ' selected' : '')}
                  key={product.id}
                  onClick={() => setSelectedId(product.id)}
                  aria-pressed={selectedId === product.id}
                >
                  <span className="product-symbol" aria-hidden="true">{product.category.toLowerCase().includes('mobile') ? '▣' : '◇'}</span>
                  <span className="product-copy"><strong>{product.name}</strong><small>{product.brand} · {product.category}</small></span>
                  <span className="product-total"><strong>{product.totalOnHand}</strong><small>units</small></span>
                </button>
              ))}
            </div>
            <div className="panel-footer">Read-only inventory · Data from PostgreSQL</div>
          </div>

          <section className="stock-panel panel" aria-labelledby="stock-title">
            <div className="panel-header stock-panel-header">
              <div><div className="eyebrow">LOCATION BREAKDOWN</div><h2 id="stock-title">Stock by location</h2></div>
              {locationCount > 0 && <span className="panel-count">{locationCount} locations</span>}
            </div>
            {stockError && <p className="inline-error" role="alert">{stockError}</p>}
            {stockLoading && <div className="stock-loading"><span className="loader" aria-hidden="true" />Loading stock…</div>}
            {!stockLoading && !stockError && selectedProduct && stock && (
              <>
                <div className="selected-product">
                  <span className="large-product-symbol" aria-hidden="true">▦</span>
                  <div><span className="product-category">{stock.product.category}</span><h3>{stock.product.name}</h3><p>{stock.product.brand} · {stock.product.tracking === 'SERIAL' ? 'Serial tracked' : 'Quantity tracked'}</p></div>
                  <div className="total-stock"><strong>{stock.sites.reduce((sum, site) => sum + site.qty, 0)}</strong><span>total units</span></div>
                </div>
                <div className="location-list">
                  {stock.sites.map((site) => (
                    <div className="location-row" key={site.id}>
                      <div className="location-name"><span className="location-code">{site.code}</span><div><strong>{site.name}</strong><small>{site.code === 'CS' ? 'Central location' : 'Store location'}</small></div></div>
                      <strong className="location-qty">{site.qty}</strong>
                    </div>
                  ))}
                  {stock.sites.length === 0 && <div className="list-message">No active locations yet.</div>}
                </div>
              </>
            )}
            {!stockLoading && !stockError && !selectedProduct && <div className="empty-stock"><span className="empty-mark">⌕</span><h3>Select a product</h3><p>Choose an item from the catalog to see its stock by location.</p></div>}
            <div className="panel-footer">Quantities are read directly from the stock balance table.</div>
          </section>
        </section>
        <footer className="inventory-footer"><span>StockRoom staging</span><span>Inventory data is for demonstration only</span></footer>
      </main>
    </div>
  );
}

export default App;
