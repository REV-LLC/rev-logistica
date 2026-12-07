'use client';

import Link from 'next/link';
import { Button, Stack, Text, Title } from '@mantine/core';
import { IconArrowLeft } from '@tabler/icons-react';

export default function EmployeeLoansPageHeader({ title, description }: { title: string; description?: string }) {
  return (
    <Stack data-page-heading-glass gap="sm">
      <Button component={Link} href="/employees" variant="light" leftSection={<IconArrowLeft size={16} />} w="fit-content">
        Empleados
      </Button>
      <div>
        <Title order={1}>{title}</Title>
        {description ? <Text c="dimmed">{description}</Text> : null}
      </div>
    </Stack>
  );
}
