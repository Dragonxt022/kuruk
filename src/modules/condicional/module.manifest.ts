import type { ModuleManifest } from '../../core/modules/types';

const manifest: ModuleManifest = {
  id: 'condicional',
  name: 'Condicional (provar em casa)',
  version: '1.0.0',
  requiresCore: '>=0.1.0',
  dependsOn: ['commercial', 'finance', 'store'],
  // Sem permissão própria: quem vende (`store.sales.create`) faz condicional. Assim os
  // cargos já existentes usam o módulo sem ninguém precisar reconfigurar nada.
  permissions: [],
  capabilities: [
    { key: 'condicional.vendas', description: 'Condicional: o cliente leva peças para provar em casa e paga só o que ficar' },
  ],
  routes: './routes',
  pages: './pages',
  views: './views',
  migrations: './migrations',
  menu: [
    { label: 'Condicional', href: '/app/condicional', permission: 'store.sales.create', capability: 'condicional.vendas', description: 'Peças que o cliente levou para provar.', icon: 'bag' },
  ],
  syncTables: [
    {
      table: 'condicionais',
      foreignKeys: { customer_id: 'customers', sale_id: 'sales' },
      excludeColumns: ['user_id'],
      children: [{ table: 'condicional_items', parentColumn: 'condicional_id', foreignKeys: { product_id: 'products' } }],
    },
  ],
};

export default manifest;
