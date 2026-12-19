use strict;
use warnings;

my $who = 'Perl';
my $single = 'it\'s $not interpolated';
my $double = "tab\there, ${who}'s turn, @{[ 1 + 2 ]}";
my $q = q{braces {nested} ok};
my $qq = qq<angle $who>;
my @words = qw(alpha beta gamma);
my $cmd = qx{echo hi};
my $back = `date`;

my $text = <<"END";
Dear $who,
  indented line
END

my $raw = <<'RAW';
No $interpolation here.
RAW

my $tidy = <<~EOT;
    stripped indent
      kept two
    EOT

if ($text =~ /Dear\s+(\w+)/i) {
    print "matched $1\n";
}
(my $copy = $text) =~ s/Dear/Hi/g;
$copy =~ tr/a-z/A-Z/;
$copy =~ y/A/a/;
my $re = qr{^\d+(?:\.\d+)?$}x;
my @parts = split /,\s*/, "a, b,c";
my $n = () = $text =~ m!e!g;
$copy =~ s{(\w+)}{<$1>}gr;
my $sprintf = sprintf('%-10s|%5.2f', $who, 3.14159);
my $len = length $who;
my $num = 0x1F + 0b101 + 017 + 1_000 + 1.5e3;
my $v = v5.36.0;
print STDERR "to stderr\n";
print {*STDOUT} "glob\n";
__END__
Anything after this line is data.
