import { StockCountPage } from '../../../../../components/inventory/stock-counts-page';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <StockCountPage id={id} />;
}
