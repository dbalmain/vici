package My::Counter;
use strict;
use warnings;
use parent -norequire, 'My::Base';
use constant MAX => 100;
use Carp qw(croak);

=head1 NAME

My::Counter - counts things

=cut

sub new {
    my ($class, %args) = @_;
    my $self = bless { count => $args{start} // 0 }, $class;
    return $self;
}

sub increment {
    my $self = shift;
    croak "too many" if $self->{count} >= MAX;
    $self->{count}++;
    return $self;
}

sub count { $_[0]{count} }

sub each_step :prototype(&@) {
    my ($code, @list) = @_;
    $code->($_) for @list;
}

sub signature ($self, $by = 1, @rest) {
    return $self->{count} + $by;
}

my $anon = sub { return "anon: @_" };
my $c = My::Counter->new(start => 5);
$c->increment->increment;
my $method = 'count';
print $c->$method, "\n";
print My::Counter::count($c), "\n";
print ref($c), " ", __PACKAGE__, "\n";

BEGIN { our $loaded = 1 }
END { print "done\n" }

eval {
    die { code => 42 };
    1;
} or do {
    my $err = $@;
    print "caught $err->{code}\n";
};

package main;
local $@;
open(my $fh, '<', $0) or die "cannot open: $!";
while (my $line = <$fh>) {
    chomp $line;
    last if $. > 2;
}
close $fh;
1;
