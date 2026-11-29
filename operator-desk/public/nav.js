(() => {
  "use strict";
  const host = document.querySelector("[data-omo-nav]");
  if (!host) return;
  const links = [
    ["Portfolio","/platform.html"],["Commission","/commissioning.html"],["Operations","/operations.html"],
    ["Trade","/trade.html"],["Evaluation","/evaluation.html"],["Finance","/finance.html"],
    ["Providers","/providers.html"],["Issuer templates","/templates.html"],["Buyer comparison","/buyer-trial.html"],
    ["Activity log","/activity.html"]
  ];
  function anchor(label, path) {
    const item = document.createElement("a");
    item.href = path;
    item.textContent = label;
    if (location.pathname === path.split("#")[0]) item.setAttribute("aria-current","page");
    return item;
  }
  const bar = document.createElement("div");
  bar.className = "omo-bar";
  const brand = anchor("Open Market Operators","/welcome.html");
  brand.className = "omo-brand";
  const symbol = document.createElement("span");
  symbol.setAttribute("aria-hidden","true");
  symbol.className="omo-symbol";
  for (let i=0;i<3;i++) symbol.append(document.createElement("i"));
  brand.prepend(symbol);
  const primary = document.createElement("nav");
  primary.className = "omo-links";
  primary.id = "omo-workspaces";
  primary.setAttribute("aria-label","Platform workspaces");
  for (const [name,path] of links.slice(0,6)) primary.append(anchor(name,path));
  const more = document.createElement("details");
  more.className = "omo-more";
  const summary = document.createElement("summary");
  summary.textContent = "More";
  more.append(summary);
  const menu = document.createElement("div");
  for (const [name,path] of links.slice(6)) menu.append(anchor(name,path));
  more.append(menu);
  primary.append(more);
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "omo-toggle";
  toggle.textContent = "Workspaces";
  toggle.setAttribute("aria-controls",primary.id);
  toggle.setAttribute("aria-expanded","false");
  function closeMenu() {
    host.removeAttribute("data-open");
    toggle.setAttribute("aria-expanded","false");
    more.open=false;
  }
  toggle.addEventListener("click",()=>{
    if (host.hasAttribute("data-open")) closeMenu();
    else {host.setAttribute("data-open","");toggle.setAttribute("aria-expanded","true");more.open=true;}
  });
  document.addEventListener("click",event=>{if (!host.contains(event.target)) closeMenu();});
  host.addEventListener("keydown",event=>{
    if (event.key==="Escape") {
      const narrow = host.hasAttribute("data-open");
      closeMenu(); (narrow?toggle:summary).focus();
    }
  });
  bar.append(brand,toggle,primary);
  host.append(bar);
})();
