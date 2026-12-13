import Link from "next/link";
import Glyph from "./Glyph";

export default function Footer() {
  return (
    <footer className="site-footer">
      <div className="wrap f-top">
        <div className="f-brand">
          <span className="name">
            <Glyph className="glyph" title={null} />
            Brain Memory
          </span>
          <p>Long-term memory for AI agents. MIT-licensed, on npm as brain-memory. Made by Omelas.</p>
        </div>
        <nav aria-label="Product">
          <span className="label">product</span>
          <Link href="/docs">Docs</Link>
          <Link href="/docs/concepts/ai-agent-memory">What is agent memory?</Link>
          <Link href="/docs/benchmarks">Benchmarks</Link>
          <Link href="/blog">Blog</Link>
          <a href="https://app.brainmemory.ai/login">Brain Cloud</a>
        </nav>
        <nav aria-label="Help">
          <span className="label">help</span>
          <Link href="/support">Support</Link>
          <a href="https://github.com/omelas-tech/brain" target="_blank" rel="noopener noreferrer">GitHub</a>
          <a href="https://www.npmjs.com/package/brain-memory" target="_blank" rel="noopener noreferrer">npm</a>
          <a href="https://omelastech.substack.com" target="_blank" rel="noopener noreferrer">Substack</a>
        </nav>
        <nav aria-label="Legal">
          <span className="label">legal</span>
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
          <Link href="/security">Security</Link>
        </nav>
      </div>
      <div className="wrap">
        <div className="f-bottom">
          <span>
            © {new Date().getFullYear()}{" "}
            <a href="https://omelas.tech" target="_blank" rel="noopener noreferrer">Omelas</a>
          </span>
          <span className="mono" style={{ fontSize: 12 }}>npm i -g brain-memory</span>
        </div>
      </div>
    </footer>
  );
}
