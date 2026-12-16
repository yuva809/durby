import { PublicBookingPage } from '../../../../components/booking/public-booking-page';

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ embed?: string }>;
}) {
  const { slug } = await params;
  const { embed } = await searchParams;
  return <PublicBookingPage slug={slug} embed={embed === '1'} />;
}
