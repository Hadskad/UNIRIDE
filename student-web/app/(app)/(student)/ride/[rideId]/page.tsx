import { RideStatusOverview } from "@/components/ride/ride-status-overview";

type RideStatusPageProps = {
  params: Promise<{
    rideId: string;
  }>;
};

export default async function RideStatusPage({ params }: RideStatusPageProps) {
  const { rideId } = await params;
  return <RideStatusOverview rideId={rideId} />;
}
