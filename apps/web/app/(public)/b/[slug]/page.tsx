import { PublicBookingPage } from '../../../../components/booking/public-booking-page';

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <PublicBookingPage slug={slug} />;
}
